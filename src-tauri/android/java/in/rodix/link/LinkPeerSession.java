package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.net.LinkPoolMerge;

// What LinkDeviceManager does with the events of one peer connection: pinning and the
// duplicate-connection tie-break on identity, routing each packet (pairing, pool, features) and
// dropping the peer on close. One instance per connection, run on that connection's reader thread;
// it was the anonymous listener inside LinkDeviceManager.attach() and moved out to keep the
// registry readable. The state it changes (peers, trust) stays on the manager.

import java.security.cert.X509Certificate;

final class LinkPeerSession implements LinkTransport.ConnectionListener {
    private static final String TAG = "LinkDeviceManager";

    private final LinkDeviceManager m;
    private final LinkTransport.PeerConnection conn;

    LinkPeerSession(LinkDeviceManager manager, LinkTransport.PeerConnection conn) {
        this.m = manager;
        this.conn = conn;
    }

    @Override
    public void onHeartbeat(String poolHash) {
        if (poolHash != null && !poolHash.equals(m.poolHash())) {
            LinkDeviceManager.ManagedPeer peer = m.findPeerByConnection(conn);
            if (peer != null && peer.trusted) {
                m.pool.send(conn);
            }
        }
    }

    @Override
    public void onIdentity(LinkIdentity.Identity identity, X509Certificate peerCert) {
        LinkTrustStore trustStore = m.trustStore;
        LinkDeviceManager.Listener listener = m.listener;
        LinkTrustStore.TrustedDevice existing = trustStore.get(identity.deviceId);
        if (existing != null) {
            try {
                String pinnedFingerprint = LinkTls.fingerprint(existing.certificate());
                String currentFingerprint = LinkTls.fingerprint(peerCert);
                if (!pinnedFingerprint.equals(currentFingerprint)) {
                    listener.onTrustMismatch(identity.deviceId);
                    conn.close();
                    return;
                }
            } catch (Exception e) {
                conn.close();
                return;
            }
        }

        // The address this peer can be reached at through Tailscale: the one this connection
        // runs over if it is a tailnet address, else the one the peer advertises.
        String peerTailscaleIp = LinkTailscale.isTailscaleAddr(conn.remoteAddress)
                ? LinkPoolMerge.bareIp(conn.remoteAddress)
                : identity.tailscaleIp;
        if (existing != null && peerTailscaleIp != null) {
            trustStore.updateTailscaleIp(identity.deviceId, peerTailscaleIp);
        }

        boolean trusted = existing != null;
        // Two connections to one device can identify at once on their own reader threads. The
        // look-up, the tie-break and the put happen as one step, or both could see no existing
        // peer and one would silently overwrite the other, leaving a connection nobody closes.
        synchronized (m.attachLock) {
            LinkDeviceManager.ManagedPeer existingPeer = m.peers.get(identity.deviceId);
            if (existingPeer != null) {
                if (existingPeer.conn == conn) {
                    return;
                }

                // When both devices dial each other at once, both sides keep the same socket:
                // the smaller deviceId keeps its outbound connection, the larger its inbound.
                // A stale existing connection is always replaced.
                boolean shouldKeepOutbound = m.myIdentity.deviceId.compareTo(identity.deviceId) < 0;
                boolean currentIsOutbound = conn.isOutgoing();
                // A LAN connection always beats one through Tailscale, so coming home leaves the
                // data-using remote link; between two of the same kind the id rule decides.
                boolean existingRemote = LinkTailscale.isRemoteAddr(existingPeer.conn.remoteAddress);
                boolean newRemote = LinkTailscale.isRemoteAddr(conn.remoteAddress);

                if (existingPeer.conn.isStale(LinkTransport.STALE_AFTER_MS)) {
                    android.util.Log.i("LinkPool", "[Link] Replacing stale connection to " + identity.deviceId.substring(0, Math.min(8, identity.deviceId.length())) + " with fresh connection.");
                    existingPeer.conn.close();
                } else if (existingRemote != newRemote) {
                    if (existingRemote) {
                        android.util.Log.i("LinkPool", "[Link] Back on the LAN: replacing the remote connection to " + identity.deviceId.substring(0, Math.min(8, identity.deviceId.length())) + ".");
                        existingPeer.conn.close();
                    } else {
                        conn.close();
                        return;
                    }
                } else if (currentIsOutbound == shouldKeepOutbound) {
                    android.util.Log.i("LinkPool", "[Link] Deterministic tie-breaker: keeping current connection to " + identity.deviceId.substring(0, Math.min(8, identity.deviceId.length())) + ".");
                    existingPeer.conn.close();
                } else {
                    android.util.Log.i("LinkPool", "[Link] Deterministic tie-breaker: dropping current duplicate connection to " + identity.deviceId.substring(0, Math.min(8, identity.deviceId.length())) + ".");
                    conn.close();
                    return;
                }
            }

            LinkPairingHandler.PairState initial = trusted
                    ? LinkPairingHandler.PairState.PAIRED
                    : LinkPairingHandler.PairState.NOT_PAIRED;

            LinkPairingHandler pairing = new LinkPairingHandler(
                    initial,
                    m.myCert.getPublicKey(),
                    () -> conn.peerCert != null ? conn.peerCert.getPublicKey() : null,
                    new LinkPairingHandler.Listener() {
                        @Override
                        public void onSendPacket(LinkPacket packet) {
                            conn.send(packet);
                        }

                        @Override
                        public void onIncomingPairRequest() {
                            LinkDeviceManager.ManagedPeer asking = m.peers.get(identity.deviceId);
                            listener.onIncomingPairRequest(identity.deviceId, identity.deviceName, identity.deviceType, m.pairingHandlerVerificationKey(identity.deviceId), asking != null && asking.pendingViaQr);
                        }

                        @Override
                        public void onPairingFailed(String code, String reason) {
                            listener.onPairingFailed(identity.deviceId, code, reason);
                        }

                        @Override
                        public void onPairingSuccessful() {
                            LinkDeviceManager.ManagedPeer peer = m.peers.get(identity.deviceId);
                            if (conn.peerCert != null) {
                                try {
                                    trustStore.pair(new LinkTrustStore.TrustedDevice(
                                            identity.deviceId,
                                            identity.deviceName,
                                            conn.peerCert.getEncoded(),
                                            System.currentTimeMillis()));
                                    String remoteIp = LinkPoolMerge.bareIp(conn.remoteAddress);
                                    if (remoteIp != null && !remoteIp.isEmpty()) {
                                        trustStore.updateLastKnownIp(identity.deviceId, remoteIp);
                                    }
                                    // Remember how to reach it through Tailscale, learned while it was only connected.
                                    if (peerTailscaleIp != null) {
                                        trustStore.updateTailscaleIp(identity.deviceId, peerTailscaleIp);
                                    }
                                    if (peer != null) {
                                        peer.trusted = true;
                                    }
                                } catch (Exception e) {
                                    // The pairing is not on disk, so it will not survive a restart.
                                    android.util.Log.e(TAG, "Could not save the pairing", e);
                                }
                            }
                            listener.onPairingSuccessful(identity.deviceId);
                            m.broadcastPoolSync();
                            m.pool.send(conn);
                        }

                        @Override
                        public void onUnpaired() {
                            trustStore.unpair(identity.deviceId);
                            LinkDeviceManager.ManagedPeer peer = m.peers.get(identity.deviceId);
                            if (peer != null) peer.trusted = false;
                            listener.onUnpaired(identity.deviceId);
                        }
                    });
            if (existingPeer != null) {
                pairing.restore(existingPeer.pairing.snapshot());
            }

            LinkDeviceManager.ManagedPeer peer = new LinkDeviceManager.ManagedPeer();
            peer.conn = conn;
            peer.pairing = pairing;
            peer.trusted = trusted;
            peer.identity = identity;
            m.peers.put(identity.deviceId, peer);
        }

        listener.onDeviceConnected(identity, trusted);
        if (trusted) {
            String remoteIp = LinkPoolMerge.bareIp(conn.remoteAddress);
            if (remoteIp != null && !remoteIp.isEmpty()) {
                trustStore.updateLastKnownIp(identity.deviceId, remoteIp);
            }
            m.sendPairedState(conn);
            m.pool.send(conn);
            m.broadcastPoolSync();
        }
    }

    @Override
    public void onPacket(LinkPacket packet) {
        String deviceId = m.findDeviceIdByConnection(conn);
        LinkDeviceManager.ManagedPeer peer = m.findPeerByConnection(conn);
        if (peer == null) return;

        if (packet.type.equals("link.pairing-state")) {
            String state = packet.body != null ? packet.body.optString("state", "") : "";
            if (state.equals("Paired")) {
                // A peer that says it is paired but is not in the trust store is not told who is in the pool.
                if (deviceId != null) m.upgradePeerIfTrusted(deviceId);
            }
            return;
        }

        if (packet.type.equals("link.pool.sync")) {
            // Anyone can open a connection, so a list from a device that is not paired would let it vouch for
            // itself. Only a paired device may say who else to trust.
            if (!peer.trusted) {
                android.util.Log.w("LinkPool", "[Link] Ignored a pool list from a device that is not paired");
                return;
            }
            m.pool.onSync(conn, deviceId, packet);
            return;
        }

        if (packet.type.equals("link.pool.remove")) {
            m.pool.onRemove(deviceId, packet);
            return;
        }

        if (packet.type.equals(LinkPairingHandler.PACKET_TYPE_PAIR)) {
            android.util.Log.i("LinkPool", "Received link.pair packet, wantsPair=" + packet.body.optBoolean("pair", false));
            if (!m.admission.admit(conn, peer, packet, m.listener)) return;
            peer.pairing.packetReceived(packet);
            return;
        }

        if (!peer.trusted) {
            // The sender considers itself paired but this device has no record of it. That is only
            // worth telling it when this device REMOVED it (so it drops this device); a device that
            // simply has not heard of the sender yet learns of it from the pool and must not be
            // unpaired by the sender's confusion. Once.
            if (!peer.notifiedNotPaired && deviceId != null && m.trustStore.get(deviceId) == null
                    && m.trustStore.removedAt(deviceId) != null
                    && peer.pairing.getState() == LinkPairingHandler.PairState.NOT_PAIRED) {
                peer.notifiedNotPaired = true;
                LinkQuiet.bestEffort(() -> conn.send(new LinkPacket(LinkPairingHandler.PACKET_TYPE_PAIR,
                        new org.json.JSONObject().put("pair", false).put("unpair", true))));
            }
            return; // feature packets from unpaired devices are ignored
        }

        if (deviceId != null) m.listener.onPacket(deviceId, packet);
    }

    @Override
    public void onClose() {
        LinkDeviceManager.ManagedPeer closingPeer = m.findPeerByConnection(conn);
        if (closingPeer != null && closingPeer.identity != null) {
            String devId = closingPeer.identity.deviceId;
            // Ignore the close if this connection was already replaced by a newer one.
            LinkDeviceManager.ManagedPeer current = m.peers.get(devId);
            if (current != null && current.conn == conn) {
                m.peers.remove(devId);
                m.listener.onDeviceDisconnected(devId);
            }
        }
    }
}
