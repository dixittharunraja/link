package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.net.LinkPoolMerge;

// Ties transport, pairing and trust together per connection, and keeps the trusted pool in sync
// between paired devices. Java counterpart of DeviceManager in core/transport.rs.
//
// This class is the connection registry (who is connected, trusted, and how to reach them). What
// happens on one connection is LinkPeerSession, pair-request admission is LinkPairAdmission, and the
// pool lists are LinkPoolSync; they share the state below, so it is package-private.

import java.security.cert.X509Certificate;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class LinkDeviceManager {
    private static final String TAG = "LinkDeviceManager";

    public interface Listener {
        void onDeviceConnected(LinkIdentity.Identity identity, boolean trusted);
        void onDeviceDisconnected(String deviceId);
        void onIncomingPairRequest(String deviceId, String deviceName, String deviceType, String verificationKey, boolean viaQr);
        /** A second device presented a QR token that had already been used. */
        void onPairingBlocked(String deviceName);
        /** A pairing QR token was used up; this is its replacement, for the QR on screen. */
        void onPairingTokenRenewed(String token);
        void onPairingSuccessful(String deviceId);
        void onPairingFailed(String deviceId, String code, String reason);
        void onUnpaired(String deviceId);
        void onTrustMismatch(String deviceId);
        void onPacket(String deviceId, LinkPacket packet);
        void onTrustListUpdated();
    }

    static class ManagedPeer {
        LinkTransport.PeerConnection conn;
        LinkPairingHandler pairing;
        volatile boolean trusted;
        boolean notifiedNotPaired;
        // The request now waiting for approval came from a device that scanned this device's QR.
        volatile boolean pendingViaQr;
        LinkIdentity.Identity identity;
        long createdAt = System.currentTimeMillis();
    }

    LinkIdentity.Identity myIdentity;
    final X509Certificate myCert;
    private final java.security.PrivateKey myKey;
    final LinkTrustStore trustStore;
    final Listener listener;
    final Map<String, ManagedPeer> peers = new ConcurrentHashMap<>();
    // Serialises the duplicate-connection decision in LinkPeerSession.onIdentity.
    final Object attachLock = new Object();
    final LinkPairAdmission admission = new LinkPairAdmission();
    final LinkPoolSync pool = new LinkPoolSync(this);

    public void setVisibilitySupplier(java.util.function.BooleanSupplier supplier) {
        admission.setVisibilitySupplier(supplier);
    }

    // The user's blocklist, asked by pool sync so a list from a paired peer cannot bring a blocked
    // device back (the blocked callback of learn() in core/pool.rs). Set once after construction.
    volatile java.util.function.Predicate<String> isBlocked = id -> false;

    public void setBlockedCheck(java.util.function.Predicate<String> check) {
        this.isBlocked = check;
    }

    public void updateMyIdentity(LinkIdentity.Identity newIdentity) {
        this.myIdentity = newIdentity;
        if (server != null) {
            server.updateMyIdentity(newIdentity);
        }
    }
    private LinkTransport.Server server;

    public LinkDeviceManager(LinkIdentity.Identity myIdentity, X509Certificate myCert,
                              java.security.PrivateKey myKey, LinkTrustStore trustStore, Listener listener) {
        this.myIdentity = myIdentity;
        this.myCert = myCert;
        this.myKey = myKey;
        this.trustStore = trustStore;
        this.listener = listener;
    }

    private String myCertFingerprint() {
        try { return LinkTls.fingerprint(myCert); } catch (Exception e) { return null; }
    }

    public void startServer(int port) throws Exception {
        server = new LinkTransport.Server(myCert, myKey, myIdentity, port, this::attach);
    }

    /**
     * Stops the server and closes every peer connection. LinkForegroundService keeps the process
     * alive after the Activity is gone, so LinkCore.load() can run again in the same process
     * and must be able to bind the port afresh.
     */
    public void shutdown() {
        if (server != null) {
            server.stop();
            server = null;
        }
        for (ManagedPeer peer : peers.values()) {
            // One socket failing to close must not keep the rest open (or the port bound).
            LinkQuiet.bestEffort(() -> {
                if (peer.conn != null) peer.conn.close();
            });
        }
        peers.clear();
    }

    /** Dials an address whose owner is not known yet (pairing, a typed address, the subnet sweep). */
    public void connectTo(String host, int port) throws Exception {
        connectTo(host, port, null);
    }

    /** Dials a paired device: the handshake itself refuses any key but the one pinned for it. */
    public void connectTo(String host, int port, String pairedDeviceId) throws Exception {
        String pin = pairedDeviceId != null ? pinnedFingerprintOf(pairedDeviceId) : null;
        LinkTransport.PeerConnection conn;
        try {
            conn = LinkTransport.connectToPeer(host, port, myCert, myKey, myIdentity, pin);
            // connectToPeer returns before the handshake; run it here so a wrong key fails this call.
            conn.handshake();
        } catch (Exception e) {
            // Not reported as a trust mismatch: the usual cause is an address that now belongs to
            // another device (a DHCP lease moved), which is not an attack and must not alarm the user.
            if (pin != null && LinkPinning.isPinMismatch(e)) {
                android.util.Log.w(TAG, "The device at " + host + " does not hold the key pinned for the one dialled");
            }
            throw e;
        }
        attach(conn);
    }

    /** Hash of the whole pool, this device included, so members of one pool send the same value. */
    String poolHash() {
        LinkIdentity.Identity me = myIdentity;
        return trustStore.computePoolHash(me != null ? me.deviceId : null, myCertFingerprint());
    }

    private void attach(LinkTransport.PeerConnection conn) {
        conn.poolHashProvider = this::poolHash;
        conn.start(new LinkPeerSession(this, conn));
    }

    /** Tells a peer this device counts it as paired; lost with the connection if it is already gone. */
    void sendPairedState(LinkTransport.PeerConnection conn) {
        LinkQuiet.bestEffort(() -> {
            org.json.JSONObject body = new org.json.JSONObject();
            body.put("state", "Paired");
            conn.send(new LinkPacket("link.pairing-state", body));
        });
    }

    ManagedPeer findPeerByConnection(LinkTransport.PeerConnection conn) {
        for (ManagedPeer peer : peers.values()) {
            if (peer.conn == conn) return peer;
        }
        return null;
    }

    String findDeviceIdByConnection(LinkTransport.PeerConnection conn) {
        for (Map.Entry<String, ManagedPeer> entry : peers.entrySet()) {
            if (entry.getValue().conn == conn) return entry.getKey();
        }
        return null;
    }

    String pairingHandlerVerificationKey(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        return peer != null ? peer.pairing.verificationKey() : null;
    }

    public String requestPairing(String deviceId) {
        return requestPairing(deviceId, null);
    }

    /** As above, carrying the one-time token of a scanned QR code. */
    public String requestPairing(String deviceId, String token) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null) {
            peer.pairing.requestPairing(token);
            return peer.pairing.verificationKey();
        }
        return null;
    }

    /** The key fingerprint of the device on this connection, as seen in its TLS certificate. */
    public String connectedFingerprintOf(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer == null || peer.conn == null || peer.conn.peerCert == null) return null;
        try { return LinkTls.fingerprint(peer.conn.peerCert); } catch (Exception e) { return null; }
    }

    /** The connected device holding this key, whatever address it came from; null when none does. */
    public String deviceIdForFingerprint(String fingerprint) {
        if (fingerprint == null || fingerprint.isEmpty()) return null;
        for (String deviceId : peers.keySet()) {
            if (fingerprint.equalsIgnoreCase(connectedFingerprintOf(deviceId))) return deviceId;
        }
        return null;
    }

    /** Opens pairing and returns the token for the QR now on screen. */
    public String openPairingWindow() {
        return admission.openWindow();
    }

    /** A fresh QR token; null when pairing is closed. */
    public String refreshPairingToken() {
        return admission.refreshToken();
    }

    public void closePairingWindow() {
        admission.closeWindow();
    }
    /** This device's key fingerprint, the one the QR carries. */
    public String fingerprint() {
        return myCertFingerprint();
    }

    public void acceptPairing(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null) peer.pairing.acceptPairing();
    }

    public void cancelPairing(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null) peer.pairing.cancelPairing();
    }

    public void rejectPairing(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null) peer.pairing.cancelPairing();
    }

    public void unpair(String deviceId) {
        unpair(deviceId, true);
    }

    /** remember=false lets go without recording a local removal (leaving the pool: joining it again
     *  must bring everyone back), as exit_pool does on the desktop. */
    public void unpair(String deviceId, boolean remember) {
        // The trust store first: the pairing handler's own onUnpaired below would otherwise record a
        // local removal even when leaving the pool; with the device already gone it records nothing.
        if (remember) trustStore.unpair(deviceId); else trustStore.forget(deviceId);
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null) {
            // A peer already gone does not need the notice; it learns from the pool list instead.
            LinkQuiet.bestEffort(() -> {
                org.json.JSONObject body = new org.json.JSONObject();
                body.put("pair", false);
                body.put("unpair", true);
                peer.conn.send(new LinkPacket(LinkPairingHandler.PACKET_TYPE_PAIR, body));
            });
            peer.pairing.unpair();
            peer.conn.closeGracefully(); // lets the queued unpair packet go out first
            peers.remove(deviceId);
        }
        listener.onUnpaired(deviceId);
    }

    public void closeConnection(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null) peer.conn.close();
    }



    // Peers that are not paired connections: a guest admitted to a tool is addressed through the
    // socket it joined on, so tool code can keep sending to "a device id" as it does for paired ones.
    private final Map<String, java.util.function.Consumer<LinkPacket>> virtualPeers = new java.util.concurrent.ConcurrentHashMap<>();

    public void registerVirtualPeer(String id, java.util.function.Consumer<LinkPacket> sink) {
        virtualPeers.put(id, sink);
    }

    public void unregisterVirtualPeer(String id) {
        virtualPeers.remove(id);
    }

    public void sendTo(String deviceId, LinkPacket packet) {
        java.util.function.Consumer<LinkPacket> virtualPeer = virtualPeers.get(deviceId);
        if (virtualPeer != null) {
            virtualPeer.accept(packet);
            return;
        }
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null && peer.trusted) peer.conn.send(packet);
    }

    /** The browser portal's HTTPS: this device's certificate, with no client certificate asked for (a browser has
     *  none). Browsers do not trust it, so a guest accepts it once. */
    javax.net.ssl.SSLContext portalTls() throws Exception {
        return LinkPinning.context(myCert, myKey, LinkPinning.presented());
    }

    /** This device's TLS certificate, for plugins that open their own payload connections. */
    public X509Certificate getMyCert() {
        return myCert;
    }

    public java.security.PrivateKey getMyKey() {
        return myKey;
    }

    /** IDs of all connected, paired devices. */
    public java.util.List<String> trustedConnectedDeviceIds() {
        java.util.List<String> result = new java.util.ArrayList<>();
        for (Map.Entry<String, ManagedPeer> entry : peers.entrySet()) {
            if (entry.getValue().trusted) result.add(entry.getKey());
        }
        return result;
    }

    /** The peer's self-reported device type ("phone", "tv", ...), or null when it is not connected. */
    public String deviceTypeOf(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer == null || peer.conn == null || peer.conn.peerIdentity == null) return null;
        return peer.conn.peerIdentity.deviceType;
    }

    /** The peer's IP for an active connection, e.g. to download a payload it announced. */
    public String remoteAddressOf(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        return peer != null ? peer.conn.remoteAddress : null;
    }

    /** Identifies the sender of an unauthenticated fast-path packet (e.g. the UDP presenter or
     *  touchpad relay) by source IP among connected trusted peers. Mirrors paired_device_at() in
     *  core/host.rs. */
    public String deviceIdForAddress(String ipAddress) {
        if (ipAddress == null) return null;
        for (Map.Entry<String, ManagedPeer> entry : peers.entrySet()) {
            ManagedPeer peer = entry.getValue();
            if (peer.trusted && ipAddress.equals(peer.conn.remoteAddress)) {
                return entry.getKey();
            }
        }
        return null;
    }

    public String anyDeviceIdForAddress(String ipAddress) {
        if (ipAddress == null) return null;
        for (Map.Entry<String, ManagedPeer> entry : peers.entrySet()) {
            ManagedPeer peer = entry.getValue();
            if (peer.conn != null && ipAddress.equals(peer.conn.remoteAddress)) {
                return entry.getKey();
            }
        }
        return null;
    }

    /** Pinned certificate fingerprint of a paired device, for verifying payload connections. */
    public String pinnedFingerprintOf(String deviceId) {
        LinkTrustStore.TrustedDevice trusted = trustStore.get(deviceId);
        if (trusted == null) return null;
        try {
            return LinkTls.fingerprint(trusted.certificate());
        } catch (Exception e) {
            return null;
        }
    }

    public boolean hasPeer(String deviceId) {
        return peers.containsKey(deviceId);
    }

    /** True when nothing has arrived from this device for timeoutMs (heartbeats arrive about every 10 s). */
    public boolean isPeerStale(String deviceId, long timeoutMs) {
        ManagedPeer peer = peers.get(deviceId);
        return peer != null && peer.conn.isStale(timeoutMs);
    }

    public boolean hasTrustedPeer(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        return peer != null && peer.trusted;
    }

    public boolean upgradePeerIfTrusted(String deviceId) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer == null) return false;
        if (peer.trusted) return true;
        LinkTrustStore.TrustedDevice trustedDev = trustStore.get(deviceId);
        if (trustedDev == null) return false;

        if (peer.conn.peerCert != null) {
            try {
                String pinnedFp = LinkTls.fingerprint(trustedDev.certificate());
                String actualFp = LinkTls.fingerprint(peer.conn.peerCert);
                if (!pinnedFp.equals(actualFp)) {
                    android.util.Log.w("LinkPool", "[Link] Pinned cert mismatch upgrading " + deviceId);
                    listener.onTrustMismatch(deviceId);
                    peer.conn.close();
                    return false;
                }
            } catch (Exception e) {
                peer.conn.close();
                return false;
            }
        }

        android.util.Log.i("LinkPool", "[Link] Upgraded peer " + deviceId.substring(0, Math.min(8, deviceId.length())) + " to trusted.");
        peer.trusted = true;
        peer.pairing.setPairState(LinkPairingHandler.PairState.PAIRED);
        String remoteIp = LinkPoolMerge.bareIp(peer.conn.remoteAddress);
        if (remoteIp != null && !remoteIp.isEmpty()) {
            trustStore.updateLastKnownIp(deviceId, remoteIp);
        }
        sendPairedState(peer.conn);
        pool.send(peer.conn);
        listener.onDeviceConnected(peer.identity, true);
        return true;
    }

    public void updatePeerName(String deviceId, String newName) {
        ManagedPeer peer = peers.get(deviceId);
        if (peer != null && peer.conn != null && peer.conn.peerIdentity != null) {
            peer.conn.peerIdentity.deviceName = newName;
        }
    }

    public static class ConnectedPeerInfo {
        public final LinkIdentity.Identity identity;
        public final boolean trusted;
        ConnectedPeerInfo(LinkIdentity.Identity identity, boolean trusted) {
            this.identity = identity;
            this.trusted = trusted;
        }
    }

    /**
     * Identity and trust state of every connected peer; mirrors connected_peers() in
     * core/transport.rs. A WebView reload rebuilds only the JS layer while these connections stay
     * up, so the UI uses this to restore their state.
     */
    public java.util.List<ConnectedPeerInfo> connectedPeers() {
        java.util.List<ConnectedPeerInfo> result = new java.util.ArrayList<>();
        for (ManagedPeer peer : peers.values()) {
            if (peer.conn.peerIdentity != null) {
                result.add(new ConnectedPeerInfo(peer.conn.peerIdentity, peer.trusted));
            }
        }
        return result;
    }

    /**
     * One heartbeat pass (LinkHeartbeat): closes connections on which nothing arrived for 80 s, and
     * sends a heartbeat on each one where nothing was sent for its interval (4 s with an active
     * session with that peer, 25 s otherwise). Returns how long until a connection next needs a look.
     * Runs on the timer thread, never the main thread: computing the pool hash reads the trust store.
     * Mirrors the per-connection heartbeat in core/transport.rs.
     */
    public long runHeartbeatCycle() {
        String currentHash = null;
        long now = System.currentTimeMillis();
        long next = LinkHeartbeat.IDLE_INTERVAL_MS;
        for (Map.Entry<String, ManagedPeer> entry : peers.entrySet()) {
            LinkTransport.PeerConnection conn = entry.getValue().conn;
            boolean active = LinkSessions.isActive(entry.getKey());
            conn.heartbeatIntervalMs = LinkHeartbeat.interval(active);
            if (LinkHeartbeat.isDead(now, conn.lastRxAt)) {
                conn.close();
                continue;
            }
            if (LinkHeartbeat.shouldSend(now, conn.lastTxAt, active)) {
                if (currentHash == null) currentHash = poolHash();
                conn.sendHeartbeat(false, currentHash);
                // The write is queued; count it as sent now so the next pass does not send it again.
                conn.lastTxAt = now;
            }
            next = Math.min(next, LinkHeartbeat.nextDueIn(now, conn.lastTxAt, conn.lastRxAt, active));
        }
        return next;
    }

    public LinkTrustStore getTrustStore() {
        return trustStore;
    }

    public void broadcastPoolSync() {
        pool.broadcast();
    }

    /** The user removed a device: every member is told (and the ones offline learn it from the lists they get
     *  when they return), then this device lets go of it. */
    public void unpairFromPool(String deviceId) {
        pool.unpairFromPool(deviceId);
    }
}
