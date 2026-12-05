package in.rodix.link;

import in.rodix.link.util.LinkQuiet;

import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// Walkie Talkie (real-time multi-party voice, WebRTC full mesh). Signaling relay only: session
// membership and SDP/ICE live in WalkieTalkieTab.tsx, and audio runs in the WebView via
// getUserMedia/RTCPeerConnection. `body` is forwarded as opaque JSON. No per-device permission:
// pairing is the trust decision for this session tool.
final class LinkWalkieTalkie extends LinkFeature {
    LinkWalkieTalkie(LinkCore core) {
        super(core);
    }

    @Override
    void registerPacketPrefixes(java.util.Map<String, LinkCore.PacketHandler> prefixHandlers) {
        prefixHandlers.put("link.walkietalkie.", (deviceId, packet) -> {
            // A call in progress signals now and then; each keeps the short heartbeat for a while.
            LinkSessions.touch(deviceId, LinkSessions.Kind.AUDIO);
            handleWalkieTalkieSignalPacket(deviceId, packet);
        });
    }


    // The server is started under SERVER_LOCK so two calls cannot both see none and bind the port
    // twice; its callbacks never take the lock. The client field is swapped under CLIENT_LOCK, held
    // only for the swap, because the client's own callbacks clear it through the same lock.
    private static final Object SERVER_LOCK = new Object();
    private static final Object CLIENT_LOCK = new Object();

    private static LinkWalkieTalkieServer takeGuestServer() {
        synchronized (SERVER_LOCK) {
            LinkWalkieTalkieServer current = LinkRuntime.get().walkieGuestServer;
            LinkRuntime.get().walkieGuestServer = null;
            return current;
        }
    }

    /** Clears the client field only while it holds `expected` (any client when null), so a late
     *  callback from an old client cannot drop a newer one; returns what was cleared. */
    private static LinkWalkieTalkieClient takeGuestClient(LinkWalkieTalkieClient expected) {
        synchronized (CLIENT_LOCK) {
            LinkWalkieTalkieClient current = LinkRuntime.get().walkieGuestClient;
            if (current == null || (expected != null && current != expected)) return null;
            LinkRuntime.get().walkieGuestClient = null;
            return current;
        }
    }

    private void handleWalkieTalkieSignalPacket(String deviceId, LinkPacket packet) {
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        data.put("type", packet.type);
        data.put("body", packet.body != null ? packet.body.toString() : "{}");
        notifyListeners("walkieTalkieSignal", data);
    }

    @LinkMethod
    public void sendWalkieTalkieSignal(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String type = call.getString("type");
        String bodyStr = call.getString("body", "{}");
        if (core.deviceManager != null && deviceId != null && type != null) {
            LinkQuiet.bestEffort(() -> core.deviceManager.sendTo(deviceId, new LinkPacket(type, new JSONObject(bodyStr))));
        }
        call.resolve();
    }

    @LinkMethod
    public void broadcastWalkieTalkieSignal(LinkCall call) {
        String type = call.getString("type");
        String bodyStr = call.getString("body", "{}");
        if (core.deviceManager != null && type != null) {
            for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                LinkQuiet.bestEffort(() -> core.deviceManager.sendTo(peerId, new LinkPacket(type, new JSONObject(bodyStr))));
            }
        }
        call.resolve();
    }

    // --- Hosting for unpaired participants (manual IP + PIN) ---
    @LinkMethod
    public void startWalkieTalkieGuestListener(LinkCall call) {
        synchronized (SERVER_LOCK) {
            startGuestListenerLocked(call);
        }
    }

    private void startGuestListenerLocked(LinkCall call) {
        if (LinkRuntime.get().walkieGuestServer != null) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("port", LinkTransport.WALKIE_TALKIE_PORT);
            call.resolve(ret);
            return;
        }
        if (core.deviceManager == null) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("error", "Not initialized");
            call.resolve(ret);
            return;
        }
        try {
            LinkWalkieTalkieServer server = new LinkWalkieTalkieServer(
                getContext(), core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), LinkTransport.WALKIE_TALKIE_PORT,
                new LinkWalkieTalkieServer.Listener() {
                    @Override
                    public void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("pin", pin);
                        data.put("remoteAddress", remoteAddress);
                        data.put("deviceName", deviceName);
                        notifyListeners("walkieTalkieGuestPinPending", data);
                    }
                    @Override
                    public void onTrustedGuestJoined(String connId, String remoteAddress, String deviceName) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("remoteAddress", remoteAddress);
                        data.put("deviceName", deviceName);
                        notifyListeners("walkieTalkieGuestJoined", data);
                    }
                    @Override
                    public void onSignal(String connId, String type, String bodyJson) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("type", type);
                        data.put("body", bodyJson);
                        notifyListeners("walkieTalkieGuestSignal", data);
                    }
                    @Override
                    public void onGuestLeft(String connId) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        notifyListeners("walkieTalkieGuestLeft", data);
                    }
                    @Override
                    public void onError(String message) {
                        android.util.Log.e(TAG, "Walkie Talkie guest listener error: " + message);
                    }
                },
                idOrIp -> LinkBlocklist.isBlocked(getContext(), idOrIp));
            server.start();
            LinkRuntime.get().walkieGuestServer = server;
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("error", e.getMessage());
            call.resolve(ret);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("port", LinkTransport.WALKIE_TALKIE_PORT);
        call.resolve(ret);
    }

    @LinkMethod
    public void stopWalkieTalkieGuestListener(LinkCall call) {
        LinkWalkieTalkieServer server = takeGuestServer();
        if (server != null) {
            LinkQuiet.bestEffort(() -> server.stop());
        }
        call.resolve();
    }

    @LinkMethod
    public void acceptWalkieTalkieGuest(LinkCall call) {
        LinkWalkieTalkieServer walkieTalkieGuestServer = LinkRuntime.get().walkieGuestServer;
        String connId = call.getString("connId");
        if (walkieTalkieGuestServer != null && connId != null) walkieTalkieGuestServer.acceptGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void rejectWalkieTalkieGuest(LinkCall call) {
        LinkWalkieTalkieServer walkieTalkieGuestServer = LinkRuntime.get().walkieGuestServer;
        String connId = call.getString("connId");
        if (walkieTalkieGuestServer != null && connId != null) walkieTalkieGuestServer.rejectGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void blockWalkieTalkieGuest(LinkCall call) {
        LinkWalkieTalkieServer walkieTalkieGuestServer = LinkRuntime.get().walkieGuestServer;
        String connId = call.getString("connId");
        if (walkieTalkieGuestServer != null && connId != null) {
            String ip = walkieTalkieGuestServer.getPendingGuestRemoteAddress(connId);
            if (ip != null) core.blockUntrustedGuest(ip, null);
            walkieTalkieGuestServer.rejectGuest(connId);
            walkieTalkieGuestServer.kickGuest(connId);
        }
        call.resolve();
    }

    // Disconnects an admitted guest without blocking, so they can rejoin (mirrors desktop's
    // kick_walkie_talkie_guest command).
    @LinkMethod
    public void kickWalkieTalkieGuest(LinkCall call) {
        LinkWalkieTalkieServer walkieTalkieGuestServer = LinkRuntime.get().walkieGuestServer;
        String connId = call.getString("connId");
        if (walkieTalkieGuestServer != null && connId != null) walkieTalkieGuestServer.kickGuest(connId);
        call.resolve();
    }

    // Blocks a paired member by deviceId (mirrors desktop's block_walkie_talkie_member command).
    // The current IP is stored too, because guest joins of untrusted tools are checked by IP
    // only (see LinkBlocklist.isBlocked).
    @LinkMethod
    public void blockWalkieTalkieMember(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String label = call.getString("label", deviceId);
        if (deviceId != null) {
            String ip = core.deviceManager != null ? core.deviceManager.remoteAddressOf(deviceId) : null;
            LinkBlocklist.add(getContext(), deviceId, label, "device", null, ip);
        }
        call.resolve();
    }

    @LinkMethod
    public void sendWalkieTalkieGuestSignal(LinkCall call) {
        LinkWalkieTalkieServer walkieTalkieGuestServer = LinkRuntime.get().walkieGuestServer;
        String connId = call.getString("connId");
        String type = call.getString("type");
        String bodyStr = call.getString("body", "{}");
        if (walkieTalkieGuestServer != null && connId != null && type != null) {
            walkieTalkieGuestServer.sendTo(connId, type, bodyStr);
        }
        call.resolve();
    }

    // --- Joining another device's session as an unpaired guest (manual IP) ---
    @LinkMethod
    public void joinWalkieTalkieGuest(LinkCall call) {
        String host = call.getString("host");
        if (core.deviceManager == null || host == null) {
            call.resolve();
            return;
        }
        final LinkWalkieTalkieClient[] self = new LinkWalkieTalkieClient[1];
        LinkWalkieTalkieClient client = new LinkWalkieTalkieClient(new LinkWalkieTalkieClient.Listener() {
            @Override
            public void onPinComputed(String pin) {
                JSObject data = new JSObject();
                data.put("pin", pin);
                notifyListeners("walkieTalkieGuestPinComputed", data);
            }
            @Override
            public void onAdmitted() {
                // No event needed: the host follows admission with a join-accepted signal, which
                // onSignal forwards.
            }
            @Override
            public void onSignal(String type, String bodyJson) {
                JSObject data = new JSObject();
                data.put("type", type);
                data.put("body", bodyJson);
                notifyListeners("walkieTalkieHostSignal", data);
            }
            @Override
            public void onEnded(String reason) {
                takeGuestClient(self[0]);
                JSObject data = new JSObject();
                data.put("reason", reason);
                notifyListeners("walkieTalkieHostEnded", data);
            }
            @Override
            public void onClosed(String reason) {
                takeGuestClient(self[0]);
                JSObject data = new JSObject();
                data.put("reason", reason);
                notifyListeners("walkieTalkieHostClosed", data);
            }
            @Override
            public void onError(String message) {
                JSObject data = new JSObject();
                data.put("message", message);
                notifyListeners("walkieTalkieHostError", data);
            }
        });
        self[0] = client;
        LinkWalkieTalkieClient old;
        synchronized (CLIENT_LOCK) {
            old = LinkRuntime.get().walkieGuestClient;
            LinkRuntime.get().walkieGuestClient = client;
        }
        if (old != null) old.disconnect();
        client.connect(host, LinkTransport.WALKIE_TALKIE_PORT, core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), core.myIdentity != null ? core.myIdentity.deviceName : "Guest");
        call.resolve();
    }

    @LinkMethod
    public void leaveWalkieTalkieGuest(LinkCall call) {
        LinkWalkieTalkieClient client = takeGuestClient(null);
        if (client != null) client.disconnect();
        call.resolve();
    }

    @LinkMethod
    public void sendWalkieTalkieGuestMessage(LinkCall call) {
        LinkWalkieTalkieClient walkieTalkieGuestClient = LinkRuntime.get().walkieGuestClient;
        String type = call.getString("type");
        String bodyStr = call.getString("body", "{}");
        if (walkieTalkieGuestClient != null && type != null) {
            walkieTalkieGuestClient.send(type, bodyStr);
        }
        call.resolve();
    }
}
