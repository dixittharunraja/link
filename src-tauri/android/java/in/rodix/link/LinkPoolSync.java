package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.security.LinkPolicy;
import in.rodix.link.net.LinkPoolMerge;

// The trusted-pool half of LinkDeviceManager: building, sending and merging link.pool.sync lists and
// passing on link.pool.remove. Split out so the connection registry does not also carry the pool's
// last-writer-wins rules; the rules themselves are in LinkPoolMerge. Mirrors core/pool.rs.

final class LinkPoolSync {
    private static final String TAG = "LinkDeviceManager";

    private final LinkDeviceManager manager;

    LinkPoolSync(LinkDeviceManager manager) {
        this.manager = manager;
    }

    private org.json.JSONArray syncList() {
        LinkTrustStore trustStore = manager.trustStore;
        org.json.JSONArray list = new org.json.JSONArray();
        for (LinkTrustStore.TrustedDevice d : trustStore.list()) {
            // One unreadable entry must not keep the rest of the pool from the list.
            LinkQuiet.bestEffort(() -> {
                org.json.JSONObject obj = new org.json.JSONObject();
                obj.put("deviceId", d.deviceId);
                obj.put("deviceName", d.deviceName);
                String pem = LinkPoolMerge.wrapPem(
                        android.util.Base64.encodeToString(d.certDer, android.util.Base64.DEFAULT));
                obj.put("certPem", pem);
                obj.put("lastKnownIp", LinkPoolMerge.listedIp(d.lastKnownIp, () -> manager.remoteAddressOf(d.deviceId)));
                obj.put("pairedAt", d.pairedAt);
                // Its type, when known, so a member never connected to it still shows the right icon.
                String type = LinkShareShortcuts.knownDeviceType(manager.trustStore.context(), manager, d.deviceId);
                if (type != null) obj.put("deviceType", type);
                list.put(obj);
            });
        }

        // This device is part of the pool too.
        LinkQuiet.bestEffort(() -> {
            org.json.JSONObject self = new org.json.JSONObject();
            self.put("deviceId", manager.myIdentity.deviceId);
            self.put("deviceName", manager.myIdentity.deviceName);
            String myPem = LinkPoolMerge.wrapPem(
                    android.util.Base64.encodeToString(manager.myCert.getEncoded(), android.util.Base64.DEFAULT));
            self.put("certPem", myPem);
            self.put("lastKnownIp", "");
            self.put("deviceType", manager.myIdentity.deviceType);
            list.put(self);
        });

        return list;
    }

    /** The pairings and the removals this device knows of: what a device that was offline needs to catch up. */
    private org.json.JSONObject body() throws org.json.JSONException {
        org.json.JSONObject body = new org.json.JSONObject();
        body.put("trustList", syncList());
        org.json.JSONArray removed = new org.json.JSONArray();
        for (java.util.Map.Entry<String, Long> e : manager.trustStore.removals().entrySet()) {
            removed.put(new org.json.JSONObject().put("deviceId", e.getKey()).put("removedAt", e.getValue()));
        }
        body.put("removed", removed);
        return body;
    }

    void send(LinkTransport.PeerConnection conn) {
        try {
            conn.send(new LinkPacket("link.pool.sync", body()));
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not send the pool list", e);
        }
    }

    void broadcast() {
        try {
            LinkPacket packet = new LinkPacket("link.pool.sync", body());
            for (LinkDeviceManager.ManagedPeer peer : manager.peers.values()) {
                if (peer.trusted) {
                    peer.conn.send(packet);
                }
            }
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not broadcast the pool list", e);
        }
    }

    /** A pool list arrived from a paired device: merge its pairings and removals (see core/pool.rs). */
    void onSync(LinkTransport.PeerConnection conn, String senderId, LinkPacket packet) {
        LinkTrustStore trustStore = manager.trustStore;
        try {
            if (packet.body == null) return;
            org.json.JSONArray trustList = packet.body.optJSONArray("trustList");
            org.json.JSONArray removals = packet.body.optJSONArray("removed");
            String senderIp = LinkInternet.isTunnelAddr(conn.remoteAddress) ? null : LinkPoolMerge.bareIp(conn.remoteAddress);
            boolean updated = false;
            java.util.List<String> dropped = new java.util.ArrayList<>();
            java.util.List<String> admitted = new java.util.ArrayList<>();

            if (removals != null) {
                for (int i = 0; i < removals.length(); i++) {
                    org.json.JSONObject r = removals.optJSONObject(i);
                    if (r == null) continue;
                    String id = r.optString("deviceId", "");
                    long at = LinkPoolMerge.clampPeerTime(r.optLong("removedAt", 0), LinkPolicy.latestPeerTime(System.currentTimeMillis()));
                    if (!LinkPoolMerge.removalApplies(id, manager.myIdentity.deviceId, senderId, LinkIdentity::isValidDeviceId)) continue;
                    boolean wasPaired = trustStore.isPaired(id);
                    if (trustStore.removeDevice(id, at) && wasPaired && !trustStore.isPaired(id)) {
                        dropped.add(id);
                        updated = true;
                    }
                }
            }

            if (trustList != null) {
                LinkPoolMerge.Lookup lookup = new LinkPoolMerge.Lookup() {
                    @Override public boolean isPaired(String id) { return trustStore.isPaired(id); }
                    @Override public Long locallyRemovedAt(String id) { return trustStore.locallyRemovedAt(id); }
                    @Override public Long removedAt(String id) { return trustStore.removedAt(id); }
                };
                for (int i = 0; i < trustList.length(); i++) {
                    // A malformed entry is skipped on its own, as in learn(); it must not end the merge.
                    org.json.JSONObject dev = trustList.optJSONObject(i);
                    if (dev == null) continue;
                    String devId = dev.optString("deviceId", "");
                    LinkPoolMerge.Decision decision = LinkPoolMerge.decideEntry(
                            devId, dev.optString("lastKnownIp", ""), dev.optLong("pairedAt", 0), manager.myIdentity.deviceId,
                            senderId, senderIp, LinkIdentity::isValidDeviceId, manager.isBlocked,
                            () -> LinkPolicy.latestPeerTime(System.currentTimeMillis()), lookup);
                    // A type the list gives fills in one this device does not know yet.
                    if (decision.action == LinkPoolMerge.Action.LEARN || (!devId.equals(manager.myIdentity.deviceId) && trustStore.isPaired(devId))) {
                        LinkShareShortcuts.learnDeviceType(trustStore.context(), devId, dev.optString("deviceType", ""));
                    }
                    switch (decision.action) {
                        case REFRESH_IP: {
                            LinkTrustStore.TrustedDevice existing = trustStore.get(devId);
                            if (existing != null && !decision.ip.equals(existing.lastKnownIp)) {
                                trustStore.updateLastKnownIp(devId, decision.ip);
                                updated = true;
                            }
                            break;
                        }
                        case TELL_SENDER_REMOVED:
                            manager.sendTo(senderId, new LinkPacket("link.pool.remove",
                                    new org.json.JSONObject().put("deviceId", devId).put("removedAt", decision.removedAt)));
                            break;
                        case LEARN: {
                            byte[] certBytes = LinkPoolMerge.certDer(dev.optString("certPem", ""));
                            if (certBytes == null) {
                                android.util.Log.w("LinkPool", "[Link] Skipped pool member " + devId.substring(0, Math.min(8, devId.length())) + ": its certificate does not parse");
                            } else {
                                long pairedAt = decision.pairedAt;
                                android.util.Log.i("LinkPool", "[Link] Auto-learning trust for pool peer " + dev.optString("deviceName", "") + " (" + devId.substring(0, Math.min(8, devId.length())) + ")");
                                trustStore.pair(new LinkTrustStore.TrustedDevice(
                                        devId,
                                        dev.optString("deviceName", ""),
                                        certBytes,
                                        pairedAt > 0 ? pairedAt : System.currentTimeMillis()
                                ));
                                if (!decision.ip.isEmpty()) {
                                    trustStore.updateLastKnownIp(devId, decision.ip);
                                }
                                admitted.add(devId);
                                updated = true;
                            }
                            break;
                        }
                        case SKIP:
                        default:
                            break;
                    }
                }
            }

            for (String id : dropped) {
                android.util.Log.i("LinkPool", "[Link] Dropped " + id.substring(0, Math.min(8, id.length())) + " from the pool: removed, as the sender told");
                manager.unpair(id);
            }
            // A connection already open to a new member was made before it was trusted: trust it now.
            for (String id : admitted) manager.upgradePeerIfTrusted(id);
            for (LinkDeviceManager.ManagedPeer p : new java.util.ArrayList<>(manager.peers.values())) {
                if (p.identity != null && !p.trusted) manager.upgradePeerIfTrusted(p.identity.deviceId);
            }
            if (updated) {
                manager.listener.onTrustListUpdated();
                broadcast();
            }
        } catch (Exception e) {
            android.util.Log.w("LinkPool", "[Link] failed to merge link.pool.sync: " + e.getMessage());
        }
    }

    /** A paired device asks for another to be removed from the pool. Only a removal not yet known is applied
     *  and passed on, so it cannot loop. */
    void onRemove(String senderId, LinkPacket packet) {
        LinkDeviceManager.ManagedPeer sender = manager.peers.get(senderId);
        if (sender == null || !sender.trusted || packet.body == null) return;
        try {
            String target = packet.body.optString("deviceId", "");
            if (!LinkPoolMerge.removalApplies(target, manager.myIdentity.deviceId, senderId, LinkIdentity::isValidDeviceId)) return;
            long at = LinkPoolMerge.clampPeerTime(packet.body.optLong("removedAt", System.currentTimeMillis()), LinkPolicy.latestPeerTime(System.currentTimeMillis()));
            if (!manager.trustStore.removeDevice(target, at)) return;
            android.util.Log.i("LinkPool", "[Link] Peer " + senderId.substring(0, Math.min(8, senderId.length())) + " requested removal of " + target.substring(0, Math.min(8, target.length())) + " from pool.");
            LinkPacket forward = new LinkPacket("link.pool.remove", new org.json.JSONObject().put("deviceId", target).put("removedAt", at));
            for (String otherId : manager.trustedConnectedDeviceIds()) {
                if (!otherId.equals(senderId) && !otherId.equals(target)) {
                    manager.sendTo(otherId, forward);
                }
            }
            manager.unpair(target);
        } catch (Exception e) {
            android.util.Log.w("LinkPool", "Failed to apply link.pool.remove: " + e.getMessage());
        }
    }

    /** The user removed a device: every member is told (and the ones offline learn it from the lists they get
     *  when they return), then this device lets go of it. */
    void unpairFromPool(String deviceId) {
        long at = System.currentTimeMillis();
        manager.trustStore.removeDevice(deviceId, at);
        try {
            LinkPacket packet = new LinkPacket("link.pool.remove", new org.json.JSONObject().put("deviceId", deviceId).put("removedAt", at));
            for (String otherId : manager.trustedConnectedDeviceIds()) {
                if (!otherId.equals(deviceId)) manager.sendTo(otherId, packet);
            }
        } catch (Exception e) {
            // The others still learn of the removal from the next pool list.
            android.util.Log.w(TAG, "Could not announce a removal", e);
        }
        manager.unpair(deviceId);
    }
}
