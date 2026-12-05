package in.rodix.link;

import in.rodix.link.util.LinkQuiet;

// What the core does when LinkDeviceManager reports a connection, pairing or trust change: keep
// permissions, discovery and the Wi-Fi lock in step, then tell the WebView. It was the anonymous
// listener in the core's start(); moved out so start() reads as the order things start in. Runs on
// the transport's reader threads, as before.

import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

final class LinkDeviceEvents implements LinkDeviceManager.Listener {
    private static final String TAG = "LinkCore";

    private final LinkCore core;
    private final LinkTrustStore trustStore;

    LinkDeviceEvents(LinkCore core, LinkTrustStore trustStore) {
        this.core = core;
        this.trustStore = trustStore;
    }

    private android.content.Context getContext() {
        return core.appContext();
    }

    private void notifyListeners(String event, JSObject data) {
        core.emit(event, data);
    }

    @Override
    public void onDeviceConnected(LinkIdentity.Identity identity, boolean trusted) {
        if (LinkBlocklist.isBlocked(getContext(), identity.deviceId)) {
            core.deviceManager.closeConnection(identity.deviceId);
            return;
        }
        if (trusted) {
            // sendInitialSync below seeds them again, so a failure here only delays the defaults.
            LinkQuiet.bestEffort(() -> {
                if (!LinkDevicePermissions.getAll(getContext()).has(identity.deviceId)) {
                    // Introduced by another pool member and never set up here: nothing behind a switch
                    // until the user answers the setup step on this phone.
                    android.util.Log.i(TAG, "[Link] Setting up a pool device seen for the first time: " + identity.deviceId);
                    LinkDevicePermissions.initializeForNewDevice(getContext(), identity.deviceId, true);
                }
            });
        }
        java.util.concurrent.CountDownLatch pending = LinkConnections.sPendingConnectWaits.remove(identity.deviceId);
        if (pending != null) pending.countDown();
        String remoteIpMatch = core.deviceManager.remoteAddressOf(identity.deviceId);
        if (remoteIpMatch != null) {
            LinkConnections.PendingIpWait ipWait = LinkConnections.sPendingIpConnectWaits.remove(remoteIpMatch);
            if (ipWait != null) {
                ipWait.resolvedDeviceId = identity.deviceId;
                ipWait.latch.countDown();
            }
        }
        JSObject data = new JSObject();
        data.put("deviceId", identity.deviceId);

        String displayName = identity.deviceName;
        if (trusted) {
            LinkTrustStore.TrustedDevice dev = trustStore.get(identity.deviceId);
            if (dev != null) {
                displayName = dev.deviceName;
            }
        }

        data.put("deviceName", displayName);
        data.put("trusted", trusted);
        String remoteIp = core.deviceManager.remoteAddressOf(identity.deviceId);
        if (remoteIp != null) {
            data.put("ipAddress", remoteIp);
            data.put("link", LinkTailscale.isRemoteAddr(remoteIp) ? "remote" : "lan");
            if (trusted) {
                LinkTrustStore trustStore = core.deviceManager != null ? core.deviceManager.getTrustStore() : LinkTrustStore.getInstance(getContext());
                LinkTrustStore.TrustedDevice existing = trustStore.get(identity.deviceId);
                boolean ipChanged = existing != null && !remoteIp.equals(existing.lastKnownIp);
                trustStore.updateLastKnownIp(identity.deviceId, remoteIp);
                // Its own word on what it is, kept for when it is offline and passed on in pool lists, so the
                // other devices show the same icon for it.
                boolean typeChanged = LinkShareShortcuts.rememberDeviceType(getContext(), identity.deviceId, identity.deviceType);
                if ((ipChanged || typeChanged) && core.deviceManager != null) {
                    core.deviceManager.broadcastPoolSync();
                }
            }
        }
        data.put("deviceType", identity.deviceType);
        try {
            data.put("incomingCapabilities", new JSArray(identity.incomingCapabilities));
            data.put("outgoingCapabilities", new JSArray(identity.outgoingCapabilities));
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to serialize capabilities", e);
        }
        notifyListeners("deviceConnected", data);
        if (trusted) {
            core.sendInitialSync(identity.deviceId);
        }
    }

    @Override
    public void onDeviceDisconnected(String deviceId) {
        // A peer that was connected and dropped may reconnect on the next broadcast;
        // backoff only applies to attempts that fail outright.
        core.connections.clearConnectBackoff(deviceId);
        core.pairing.peerCapabilities.remove(deviceId); // a fresh connect resends them
        LinkInputRelay.forgetInputTokens(deviceId);
        if (core.internet != null) core.internet.peerLost();
        core.telephony.notificationIconsSent.remove(deviceId); // a fresh connect gets the icons again

        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        notifyListeners("deviceDisconnected", data);
    }

    @Override
    public void onIncomingPairRequest(String deviceId, String deviceName, String deviceType, String verificationKey, boolean viaQr) {
        // Blocked, or no screen open to ask on (Link running in the background): answered at once,
        // so the other device is not left waiting for a prompt nobody sees.
        if (LinkBlocklist.isBlocked(getContext(), deviceId) || !core.hasPage()) {
            core.deviceManager.rejectPairing(deviceId);
            return;
        }
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        data.put("deviceName", deviceName);
        data.put("deviceType", deviceType);
        data.put("verificationKey", verificationKey);
        data.put("viaQr", viaQr);
        notifyListeners("incomingPairRequest", data);
    }

    @Override
    public void onPairingBlocked(String deviceName) {
        JSObject data = new JSObject();
        data.put("deviceName", deviceName);
        notifyListeners("pairingBlocked", data);
    }

    @Override
    public void onPairingTokenRenewed(String token) {
        JSObject data = new JSObject();
        data.put("token", token);
        notifyListeners("pairingTokenRenewed", data);
    }

    @Override
    public void onPairingSuccessful(String deviceId) {
        // Paired on this phone with the user here: the Recommended set, then the setup step (sendInitialSync).
        LinkDevicePermissions.initializeForNewDevice(getContext(), deviceId, false);
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        notifyListeners("pairingSuccessful", data);
        core.sendInitialSync(deviceId);
    }

    @Override
    public void onPairingFailed(String deviceId, String code, String reason) {
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        data.put("reason", reason);
        data.put("code", code);
        notifyListeners("pairingFailed", data);
    }

    @Override
    public void onUnpaired(String deviceId) {
        // A hidden paired device was listed as discovered; once removed it must not show as nearby.
        LinkConnections.sDiscoveredPeers.remove(deviceId);
        LinkDiscovery.Watcher watcher = core.connections.discoveryWatcher != null ? core.connections.discoveryWatcher : LinkConnections.sDiscoveryWatcher;
        if (watcher != null) watcher.forget(deviceId);
        LinkDevicePermissions.deletePermissionsForDevice(getContext(), deviceId);
        LinkInputRelay.forgetInputTokens(deviceId);
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        notifyListeners("unpaired", data);
    }

    @Override
    public void onTrustMismatch(String deviceId) {
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        notifyListeners("trustMismatch", data);
    }

    @Override
    public void onTrustListUpdated() {
        if (core.deviceManager != null) {
            for (LinkTrustStore.TrustedDevice d : core.deviceManager.getTrustStore().list()) {
                core.connections.clearConnectBackoff(d.deviceId);
            }
        }
        core.connections.attemptTrustedReconnects();
        if (core.deviceManager != null) LinkShareShortcuts.refreshShortcuts(getContext(), core.deviceManager);
        JSObject data = new JSObject();
        notifyListeners("trustListUpdated", data);
    }

    @Override
    public void onPacket(String deviceId, LinkPacket packet) {
        core.dispatchPacket(deviceId, packet);
    }
}
