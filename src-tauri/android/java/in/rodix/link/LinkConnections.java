package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.net.LinkPoolMerge;
import in.rodix.link.net.LinkSweepSchedule;

import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

// Finding and keeping connections: LAN discovery (and the nearby list it feeds), connecting to and
// requesting pairing with a discovered or typed device, redialing paired devices with backoff, the
// subnet scan and network-change handling, and this device's own addresses.
final class LinkConnections extends LinkFeature {
    LinkConnections(LinkCore core) {
        super(core);
    }

    // An orphaned watcher keeps discovering and dialing peers through a stale deviceManager,
    // creating duplicate connections in a loop.
    @android.annotation.SuppressLint("StaticFieldLeak") // holds only the application context (constructor)
    static volatile LinkDiscovery.Watcher sDiscoveryWatcher;
    static final java.util.Map<String, JSObject> sDiscoveredPeers = new java.util.concurrent.ConcurrentHashMap<>();
    // Lets requestPairing() wait for a discovered peer's identity handshake after connecting to
    // it (mirrors desktop's connect-then-wait in request_pairing() in core/transport.rs).
    static final java.util.Map<String, java.util.concurrent.CountDownLatch> sPendingConnectWaits = new java.util.concurrent.ConcurrentHashMap<>();
    static final java.util.Map<String, PendingIpWait> sPendingIpConnectWaits = new java.util.concurrent.ConcurrentHashMap<>();
    static class PendingIpWait {
        final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        String resolvedDeviceId;
    }

    LinkDiscovery.Watcher discoveryWatcher;

    final android.os.Handler trustedReconnectHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    Runnable trustedReconnectRunnable;
    private java.util.List<String> lastLocalIps = new java.util.ArrayList<>();

    // Prevents overlapping connectTo() attempts at a peer from successive discovery broadcasts.
    private final java.util.Set<String> connectingDeviceIds = java.util.concurrent.ConcurrentHashMap.newKeySet();
    // Exponential backoff for connect attempts that fail outright, such as a stale discovery entry
    // (mirrors core/reconnect.rs). Cleared on disconnect, so a peer that was connected and dropped
    // reconnects on the next broadcast without delay.
    private static class Backoff { long nextAttemptAt; int failCount; }
    private final java.util.Map<String, Backoff> reconnectBackoff = new java.util.concurrent.ConcurrentHashMap<>();
    private static final long MIN_BACKOFF_MS = 1000;
    private static final long MAX_BACKOFF_MS = 15000;

    private void recordConnectFailure(String deviceId) {
        Backoff b = reconnectBackoff.computeIfAbsent(deviceId, k -> new Backoff());
        b.failCount++;
        long delayMs = Math.min((long) (MIN_BACKOFF_MS * Math.pow(2, b.failCount - 1)), MAX_BACKOFF_MS);
        b.nextAttemptAt = System.currentTimeMillis() + delayMs;
    }

    void clearConnectBackoff(String deviceId) {
        reconnectBackoff.remove(deviceId);
    }

    private boolean canAttemptConnect(String deviceId) {
        Backoff b = reconnectBackoff.get(deviceId);
        return b == null || System.currentTimeMillis() >= b.nextAttemptAt;
    }

    void startDiscovery(LinkTls.TlsIdentity tls) {
        String myFingerprint = "";
        try {
            myFingerprint = LinkTls.fingerprint(tls.certificate);
        } catch (Exception ignored) {
            // No fingerprint yet: discovery still runs, it just cannot advertise one.
        }
        discoveryWatcher = new LinkDiscovery.Watcher(getContext(), core.myIdentity, myFingerprint, (ip, peer) -> {
            if (LinkBlocklist.isBlocked(getContext(), peer.deviceId) || LinkBlocklist.isBlocked(getContext(), ip)) {
                return;
            }

            // The device manager's store, not a fresh one per datagram (each would re-read the file).
            LinkTrustStore discoveryStore = core.deviceManager != null ? core.deviceManager.getTrustStore() : LinkTrustStore.getInstance(getContext());
            boolean isPaired = discoveryStore.isPaired(peer.deviceId);

            // An unpaired device with visibility off is hidden entirely.
            if (!isPaired && !peer.visibility) {
                return;
            }

            String displayName = peer.deviceName != null ? peer.deviceName : peer.deviceId.substring(0, Math.min(8, peer.deviceId.length()));
            if (isPaired) {
                LinkTrustStore.TrustedDevice dev = discoveryStore.get(peer.deviceId);
                if (dev != null && dev.deviceName != null) {
                    displayName = dev.deviceName;
                }
            }

            // Heard again after going quiet (its entry had expired) or at a new address: it just woke up or
            // moved, so it is dialled now rather than after the backoff its silence built up.
            JSObject before = sDiscoveredPeers.get(peer.deviceId);
            boolean heardAnew = before == null || !ip.equals(before.getString("ipAddress"));
            if (isPaired && heardAnew) clearConnectBackoff(peer.deviceId);

            JSObject info = new JSObject();
            info.put("deviceId", peer.deviceId);
            info.put("deviceName", displayName);
            info.put("deviceType", peer.deviceType != null ? peer.deviceType : "desktop");
            info.put("ipAddress", ip);
            info.put("trusted", isPaired);
            info.put("connected", core.deviceManager.hasPeer(peer.deviceId));
            sDiscoveredPeers.put(peer.deviceId, info);
            notifyListeners("deviceDiscovered", info);

            if (!isPaired) {
                return; // only paired devices are auto-connected
            }

            String currentIp = core.deviceManager != null ? core.deviceManager.remoteAddressOf(peer.deviceId) : null;
            // A multi-homed PC may broadcast from any adapter, so a new source address alone
            // does not mean the connection is stale. Only a connection gone quiet is replaced;
            // otherwise it would drop and redial on every broadcast.
            if (currentIp != null && !currentIp.equals(ip) && core.deviceManager.isPeerStale(peer.deviceId, LinkTransport.STALE_AFTER_MS)) {
                android.util.Log.i(TAG, "[Link] Closing stale connection to peer " + peer.deviceId.substring(0, Math.min(8, peer.deviceId.length())) + " at old IP " + currentIp);
                if (core.deviceManager != null) {
                    core.deviceManager.closeConnection(peer.deviceId);
                }
            }
            discoveryStore.updateLastKnownIp(peer.deviceId, ip);

            if (core.deviceManager != null && isPaired) {
                if (core.deviceManager.upgradePeerIfTrusted(peer.deviceId)) {
                    return;
                }
                // Heard on the LAN while connected through Tailscale: we are home. Dial the LAN
                // address and leave the remote link up; the duplicate rule drops it once the LAN one is in.
                boolean upgradeFromRemote = core.deviceManager.hasTrustedPeer(peer.deviceId) && isRemoteLink(peer.deviceId)
                        && !LinkTailscale.isRemoteAddr(ip);
                if ((!core.deviceManager.hasTrustedPeer(peer.deviceId) || upgradeFromRemote) && canAttemptConnect(peer.deviceId)
                        && connectingDeviceIds.add(peer.deviceId)) {
                    if (!upgradeFromRemote && core.deviceManager.hasPeer(peer.deviceId)) {
                        core.deviceManager.closeConnection(peer.deviceId);
                    }
                    android.util.Log.i(TAG, "Discovered trusted peer " + peer.deviceName + " at " + ip + ". Connecting...");
                    LinkExecutors.run(() -> {
                        try {
                            core.deviceManager.connectTo(ip, LinkTransport.LINK_PORT, peer.deviceId);
                            clearConnectBackoff(peer.deviceId);
                        } catch (Exception e) {
                            android.util.Log.e(TAG, "Failed connecting to discovered peer " + ip, e);
                            recordConnectFailure(peer.deviceId);
                        } finally {
                            connectingDeviceIds.remove(peer.deviceId);
                        }
                    });
                }
            }
        }, expiredDeviceId -> {
            sDiscoveredPeers.remove(expiredDeviceId);
            JSObject data = new JSObject();
            data.put("deviceId", expiredDeviceId);
            notifyListeners("deviceExpired", data);

            if (core.deviceManager != null) {
                for (LinkDeviceManager.ConnectedPeerInfo info : core.deviceManager.connectedPeers()) {
                    if (info.identity.deviceId.equals(expiredDeviceId) && !info.trusted) {
                        android.util.Log.i(TAG, "Closing stale connection to undiscoverable peer " + expiredDeviceId.substring(0, Math.min(8, expiredDeviceId.length())));
                        core.deviceManager.closeConnection(expiredDeviceId);
                        break;
                    }
                }
            }
        });
        core.settings = new LinkSettings(getContext());
        core.settings.load();
        discoveryWatcher.start(core.settings.discoveryVisibility);
        // Pair requests are judged by Device Visibility: a hidden device takes only a QR code's token.
        core.deviceManager.setVisibilitySupplier(() -> core.settings != null && core.settings.discoveryVisibility);
        sDiscoveryWatcher = discoveryWatcher;

        trustedReconnectRunnable = new Runnable() {
            @Override
            public void run() {
                attemptTrustedReconnectsAsync();
            }
        };
        trustedReconnectHandler.removeCallbacksAndMessages(null);
        trustedReconnectHandler.post(trustedReconnectRunnable);
        watchNetwork();
    }

    // How long announcements are heard after the app is opened or the nearby list is read (LinkDiscovery.listenFor).
    static final long LISTEN_WHILE_IN_USE_MS = 60_000;
    // While a paired device is missing it is redialled this often, at its last known address. Without it the
    // phone redialled only on hearing an announcement, a network change or the app reopening, so a device
    // whose announcements never arrive (a hidden PC, a hotspot or router that drops broadcasts) was lost
    // until something else happened. The per-device backoff (canAttemptConnect) still applies.
    static final long REDIAL_EVERY_MS = 10_000;
    private long lastRedialMs;
    private volatile boolean anyPairedMissing;

    /** Called from the app heartbeat: redials paired devices that are not connected, at most every REDIAL_EVERY_MS. */
    /** Returns whether a paired device is missing, so the caller comes back within REDIAL_EVERY_MS. */
    boolean redialMissingIfDue() {
        if (!anyPairedMissing) return false;
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastRedialMs < REDIAL_EVERY_MS) return true;
        lastRedialMs = now;
        attemptTrustedReconnectsAsync();
        return true;
    }

    // Announce quickly only while a paired device is missing (or nothing is paired yet); see LinkDiscovery.
    void updateDiscoveryPace() {
        LinkDiscovery.Watcher watcher = discoveryWatcher != null ? discoveryWatcher : sDiscoveryWatcher;
        if (watcher == null || core.deviceManager == null) return;
        java.util.Collection<LinkTrustStore.TrustedDevice> trusted = core.deviceManager.getTrustStore().list();
        java.util.List<String> connected = core.deviceManager.trustedConnectedDeviceIds();
        boolean allConnected = !trusted.isEmpty();
        boolean missing = false;
        for (LinkTrustStore.TrustedDevice device : trusted) {
            if (!connected.contains(device.deviceId)) {
                allConnected = false;
                missing = true;
            }
            // Keep listening for the LAN while connected through Tailscale, so coming home is noticed
            // (as core/reconnect.rs does).
            else if (isRemoteLink(device.deviceId)) allConnected = false;
        }
        anyPairedMissing = missing;
        watcher.setFastMode(!allConnected);
    }

    @LinkMethod
    public void getDiscoveredDevices(LinkCall call) {
        // The UI is showing nearby devices: keep hearing announcements while it does.
        LinkDiscovery.Watcher watcher = discoveryWatcher != null ? discoveryWatcher : sDiscoveryWatcher;
        if (watcher != null) watcher.listenFor(LISTEN_WHILE_IN_USE_MS);
        JSArray arr = new JSArray();
        for (JSObject obj : sDiscoveredPeers.values()) {
            arr.put(obj);
        }
        JSObject ret = new JSObject();
        ret.put("devices", arr);
        call.resolve(ret);
    }

    /** Whether a connected peer is reached through Tailscale rather than the LAN. */
    private boolean isRemoteLink(String deviceId) {
        return core.deviceManager != null && LinkTailscale.isRemoteAddr(core.deviceManager.remoteAddressOf(deviceId));
    }

    @LinkMethod
    public void connectTo(LinkCall call) {
        String host = call.getString("host");
        Integer portVal = call.getInt("port");
        int port = (portVal == null || portVal == 0) ? LinkTransport.LINK_PORT : portVal;

        if ("127.0.0.1".equals(host) || "localhost".equals(host) || "::1".equals(host)) {
            call.reject("A device cannot connect to itself.");
            return;
        }

        try {
            java.util.List<java.net.NetworkInterface> interfaces = java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces());
            for (java.net.NetworkInterface intf : interfaces) {
                java.util.List<java.net.InetAddress> addrs = java.util.Collections.list(intf.getInetAddresses());
                for (java.net.InetAddress addr : addrs) {
                    if (addr.getHostAddress().equals(host)) {
                        call.reject("A device cannot connect to itself.");
                        return;
                    }
                }
            }
        } catch (Exception ignored) {
            // Interfaces unreadable: skip the self-connect guard; the handshake refuses our own id anyway.
        }

        try {
            core.deviceManager.connectTo(host, port);
            call.resolve();
        } catch (Exception e) {
            call.reject("Connect failed: " + e.getMessage());
        }
    }

    private void scanSubnet() {
        android.util.Log.i(TAG, "[Link] LAN change detected or startup: scanning local subnet...");
        java.util.List<String> targets = LinkLocalAddresses.subnetPeers();
        if (targets.isEmpty()) return;

        // The shared sweep pool (16 threads, see LinkExecutors), not a fresh pool per sweep.
        java.util.concurrent.ExecutorService executor = LinkExecutors.sweep();
        for (String ip : targets) {
            executor.execute(() -> {
                try {
                    java.net.Socket socket = new java.net.Socket();
                    socket.connect(new java.net.InetSocketAddress(ip, LinkTransport.LINK_PORT), 1000);
                    socket.close();
                    if (core.deviceManager != null && core.deviceManager.deviceIdForAddress(ip) != null) return;
                    android.util.Log.i(TAG, "[Link] Subnet scan found active listener at " + ip + ". Connecting...");
                    LinkExecutors.run(() -> {
                        try {
                            core.deviceManager.connectTo(ip, LinkTransport.LINK_PORT);
                        } catch (Exception e) {
                            // Something answered on the Link port, so a failure here is worth knowing about.
                            android.util.Log.w(TAG, "[Link] Subnet scan could not connect to " + ip, e);
                        }
                    });
                } catch (Exception ignored) {
                    // Nothing listening at this address: the usual answer for most of the subnet.
                }
            });
        }
    }

    private boolean screenOn() {
        android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        return pm == null || pm.isInteractive();
    }

    // Static like sDiscoveryWatcher: it outlives the activity, and a reattach replaces it.
    private static android.net.ConnectivityManager.NetworkCallback sNetworkCallback;

    /** Reacts to the device changing networks. Connections made over the old network are dead but
     *  would otherwise only be noticed by the heartbeat timeout, and the backoff built up while
     *  offline should not delay the first attempt on the new network. */
    private void watchNetwork() {
        android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getContext().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
        if (cm == null) return;
        if (sNetworkCallback != null) {
            LinkQuiet.bestEffort(() -> cm.unregisterNetworkCallback(sNetworkCallback));
            sNetworkCallback = null;
        }
        final android.net.ConnectivityManager.NetworkCallback callback = new android.net.ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(android.net.Network network) {
                refreshConnections(false);
                // The rendezvous connection and any tunnel ran over the old network.
                if (core.internet != null) core.internet.restart();
            }

            @Override
            public void onLinkPropertiesChanged(android.net.Network network, android.net.LinkProperties properties) {
                refreshConnections(false);
            }

            @Override
            public void onLost(android.net.Network network) {
                refreshConnections(true);
            }
        };
        try {
            cm.registerDefaultNetworkCallback(callback);
            sNetworkCallback = callback;
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not watch network changes", e);
        }

        // Wi-Fi without internet (a LAN-only router, a PC's hotspot) never becomes the default network, so the
        // callback above does not hear it come up. Paired devices are on exactly such networks, so Wi-Fi and
        // Ethernet are watched for themselves as well.
        if (sLanCallback != null) {
            LinkQuiet.bestEffort(() -> cm.unregisterNetworkCallback(sLanCallback));
            sLanCallback = null;
        }
        final android.net.ConnectivityManager.NetworkCallback lanCallback = new android.net.ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(android.net.Network network) {
                refreshConnections(false);
            }

            @Override
            public void onLost(android.net.Network network) {
                refreshConnections(true);
            }
        };
        try {
            android.net.NetworkRequest request = new android.net.NetworkRequest.Builder()
                    .addTransportType(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                    .addTransportType(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)
                    .removeCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build();
            cm.registerNetworkCallback(request, lanCallback);
            sLanCallback = lanCallback;
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not watch Wi-Fi networks", e);
        }
    }

    private static android.net.ConnectivityManager.NetworkCallback sLanCallback;

    // After a network change the first dial often fails: Wi-Fi reports itself up a moment before it carries
    // traffic, and the peer may still be rejoining too. So paired devices are redialled at these delays as well,
    // with no backoff, and the CPU is kept awake meanwhile: with the screen off the app's timers stop while the
    // CPU sleeps, and the next try would wait until the user picked up the phone.
    private static final long[] SETTLE_RETRIES_MS = {2_000, 5_000, 10_000, 20_000, 30_000};
    private final Object settleToken = new Object();
    private android.os.PowerManager.WakeLock settleWakeLock;

    void refreshConnections(boolean dropConnections) {
        trustedReconnectHandler.post(() -> {
            if (core.deviceManager == null) return;
            for (LinkTrustStore.TrustedDevice d : core.deviceManager.getTrustStore().list()) {
                clearConnectBackoff(d.deviceId);
                if (dropConnections && core.deviceManager.hasPeer(d.deviceId) && !stillReachable(d.deviceId)) {
                    core.deviceManager.closeConnection(d.deviceId);
                }
            }
            if (discoveryWatcher != null) discoveryWatcher.networkChanged();
            // The UI shows this device's addresses (in the pairing and tool QR codes) and reads them again.
            notifyListeners("localAddressesChanged", new JSObject());
            attemptTrustedReconnectsAsync();
            scheduleSettleRetries();
        });
    }

    /** Redials missing paired devices a few more times after a network change (SETTLE_RETRIES_MS). Main thread. */
    private void scheduleSettleRetries() {
        // A burst of network events (Wi-Fi up, then its addresses) starts the series over once.
        trustedReconnectHandler.removeCallbacksAndMessages(settleToken);
        long last = SETTLE_RETRIES_MS[SETTLE_RETRIES_MS.length - 1];
        try {
            if (settleWakeLock == null) {
                android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
                if (pm != null) {
                    settleWakeLock = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "Link:reconnect");
                    settleWakeLock.setReferenceCounted(false);
                }
            }
            // Timed, so it is let go even if the retries are cancelled; released early once all are connected.
            if (settleWakeLock != null) settleWakeLock.acquire(last + 5_000);
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not keep the CPU awake while reconnecting", e);
        }
        for (long delay : SETTLE_RETRIES_MS) {
            trustedReconnectHandler.postAtTime(() -> {
                if (core.deviceManager == null) return;
                java.util.List<String> connected = core.deviceManager.trustedConnectedDeviceIds();
                boolean missing = false;
                for (LinkTrustStore.TrustedDevice d : core.deviceManager.getTrustStore().list()) {
                    if (connected.contains(d.deviceId) && !isRemoteLink(d.deviceId)) continue;
                    missing = true;
                    clearConnectBackoff(d.deviceId);
                }
                if (!missing) {
                    trustedReconnectHandler.removeCallbacksAndMessages(settleToken);
                    releaseSettleWakeLock();
                    return;
                }
                if (discoveryWatcher != null) discoveryWatcher.broadcastNow();
                attemptTrustedReconnectsAsync();
                if (delay == last) releaseSettleWakeLock();
            }, settleToken, android.os.SystemClock.uptimeMillis() + delay);
        }
    }

    private void releaseSettleWakeLock() {
        try {
            if (settleWakeLock != null && settleWakeLock.isHeld()) settleWakeLock.release();
        } catch (Exception ignored) {
            // The timed wake lock may have expired on its own; releasing it again is not needed.
        }
    }

    /**
     * Whether a connection still runs over a network this device is on. "Default network lost" is reported
     * whenever Android swaps its default between Wi-Fi and mobile data (on a hotspot without validated
     * internet this happens repeatedly, and on the phone hosting the hotspot every mobile-data blip does it),
     * while connections over the hotspot or LAN are untouched. Closing those dropped the phone from every
     * device at once, and each then took its backoff to come back.
     */
    private boolean stillReachable(String deviceId) {
        String addr = core.deviceManager.remoteAddressOf(deviceId);
        if (addr == null) return false;
        String ip = LinkPoolMerge.bareIp(addr);
        if (LinkTailscale.isTailscaleAddr(ip)) return LinkTailscale.localAddress() != null;
        // A tunnel follows the network itself (LinkInternet restarts on a change).
        if (LinkInternet.isTunnelAddr(ip)) return true;
        return LinkTailscale.onLocalSubnet(ip);
    }

    private final LinkSweepSchedule sweepSchedule = new LinkSweepSchedule();

    /** Same as attemptTrustedReconnects, off the calling (UI) thread: it reads the trust store and settings files. */
    void attemptTrustedReconnectsAsync() {
        // attemptTrustedReconnects is synchronized, so passes queued from several triggers run one at a time.
        LinkExecutors.run(this::attemptTrustedReconnects);
    }

    synchronized void attemptTrustedReconnects() {
        if (core.deviceManager == null) return;

        java.util.List<String> currentIps = LinkLocalAddresses.sorted();
        boolean networkChanged = !currentIps.equals(lastLocalIps);
        if (networkChanged) lastLocalIps = currentIps;

        java.util.List<String[]> targets = new java.util.ArrayList<>(); // {deviceId, ip}
        boolean hasPeerWithoutIp = false;
        // "Use Tailscale when away": reach a peer through the tailnet only when this device has
        // Tailscale connected and the peer's tailnet address is known.
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.load();
        boolean remoteAllowed = core.settings.remoteTailscale && LinkTailscale.localAddress() != null;
        for (LinkTrustStore.TrustedDevice dev : core.deviceManager.getTrustStore().list()) {
            if (core.deviceManager.upgradePeerIfTrusted(dev.deviceId)) continue;
            String lanIp = dev.lastKnownIp != null && !dev.lastKnownIp.isEmpty() ? dev.lastKnownIp : null;
            String remoteIp = remoteAllowed ? dev.tailscaleIp : null;
            Backoff attempts = reconnectBackoff.get(dev.deviceId);
            int failures = attempts == null ? 0 : attempts.failCount;
            // The LAN address wins; the remote one is used when that address is on a network this
            // device is no longer on, or did not answer.
            String target = (remoteIp != null && (lanIp == null || !LinkTailscale.onLocalSubnet(lanIp) || failures >= 1)) ? remoteIp : lanIp;
            if (target != null) {
                targets.add(new String[]{dev.deviceId, target});
            } else if (!core.deviceManager.hasTrustedPeer(dev.deviceId)) {
                hasPeerWithoutIp = true;
            }
        }

        // The sweep runs on a network change, and otherwise only for a paired device with no known
        // address, with the screen on and backing off (LinkSweepSchedule).
        if (!hasPeerWithoutIp && !networkChanged) {
            sweepSchedule.reset();
        } else if (sweepSchedule.shouldSweep(android.os.SystemClock.elapsedRealtime(), screenOn(), networkChanged)) {
            scanSubnet();
        }

        for (int i = 0; i < targets.size(); i++) {
            final String targetDeviceId = targets.get(i)[0];
            final String targetIp = targets.get(i)[1];
            if (core.deviceManager.upgradePeerIfTrusted(targetDeviceId)) continue;
            if (core.deviceManager.hasTrustedPeer(targetDeviceId) || !canAttemptConnect(targetDeviceId)) continue;
            if (core.deviceManager.hasPeer(targetDeviceId)) {
                core.deviceManager.closeConnection(targetDeviceId);
            }
            final int delay = i * 250;
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                if (core.deviceManager == null || core.deviceManager.hasTrustedPeer(targetDeviceId) || !connectingDeviceIds.add(targetDeviceId)) return;
                LinkExecutors.run(() -> {
                    try {
                        core.deviceManager.connectTo(targetIp, LinkTransport.LINK_PORT, targetDeviceId);
                        clearConnectBackoff(targetDeviceId);
                    } catch (Exception e) {
                        recordConnectFailure(targetDeviceId);
                    } finally {
                        connectingDeviceIds.remove(targetDeviceId);
                    }
                });
            }, delay);
        }
    }
}
