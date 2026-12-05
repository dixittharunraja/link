package in.rodix.link;

import in.rodix.link.util.LinkQuiet;

import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// Hosting Remote Mic: starting and stopping LinkRemoteMicServer and handing paired peers their
// one-time join tokens. Split out of LinkAudioSessions, which keeps the @LinkMethod entry points
// (LinkCore only finds those on registered features) and the shared statics and lock.
final class LinkRemoteMicHost {
    private static final String TAG = LinkFeature.TAG;
    // Audio Relay's control/UDP pair is AUDIO_RELAY_PORT and +1, so Remote Mic takes the next one.
    static final int PORT = LinkTransport.AUDIO_RELAY_PORT + 2;

    private final LinkAudioSessions sessions;

    LinkRemoteMicHost(LinkAudioSessions sessions) {
        this.sessions = sessions;
    }

    private void sendStarted(LinkRemoteMicServer server, String peerId) {
        LinkCore core = sessions.core;
        String token = server.issueToken(peerId, core.getDeviceDisplayName(peerId));
        // A peer that disconnected meanwhile asks again with link.remotemic.query.
        LinkQuiet.bestEffort(() -> {
            JSONObject body = new JSONObject();
            body.put("token", token);
            body.put("port", PORT);
            core.deviceManager.sendTo(peerId, new LinkPacket("link.remotemic.started", body));
        });
    }

    void handleQueryPacket(String deviceId) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        if (remoteMicServer == null || sessions.core.deviceManager == null) return;
        sendStarted(remoteMicServer, deviceId);
    }

    void stop() {
        LinkRemoteMicServer server;
        synchronized (LinkAudioSessions.AUDIO_LOCK) {
            server = LinkRuntime.get().remoteMicServer;
            LinkRuntime.get().remoteMicServer = null;
        }
        if (server == null) return;
        LinkCore core = sessions.core;
        if (core.deviceManager != null) {
            for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                core.deviceManager.sendTo(peerId, new LinkPacket("link.remotemic.ended", new JSONObject()));
            }
        }
        try {
            server.stop();
        } catch (Exception e) {
            android.util.Log.e(TAG, "Error stopping RemoteMicServer", e);
        }
        sessions.updateSessionNotification();
    }

    void launch(LinkCall call) {
        LinkCore core = sessions.core;
        if (core.deviceManager == null) {
            call.resolve(LinkAudioSessions.startFailed("Not initialized"));
            return;
        }
        try {
            LinkRemoteMicServer server = new LinkRemoteMicServer(
                sessions.getContext(), core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), PORT,
                new LinkRemoteMicServer.Listener() {
                    @Override
                    public void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("pin", pin);
                        data.put("remoteAddress", remoteAddress);
                        data.put("deviceName", deviceName);
                        sessions.notifyListeners("remoteMicGuestPinPending", data);
                    }
                    @Override
                    public void onListenerJoined(String connId, String label) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("label", label);
                        sessions.notifyListeners("remoteMicListenerJoined", data);
                    }
                    @Override
                    public void onListenerLeft(String connId) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        sessions.notifyListeners("remoteMicListenerLeft", data);
                    }
                    @Override
                    public void onError(String message) {
                        JSObject data = new JSObject();
                        data.put("message", message);
                        sessions.notifyListeners("remoteMicError", data);
                    }
                }, idOrIp -> LinkBlocklist.isBlocked(sessions.getContext(), idOrIp));
            server.start();
            server.startCapture();
            LinkRemoteMicServer replaced;
            synchronized (LinkAudioSessions.AUDIO_LOCK) {
                replaced = LinkRuntime.get().remoteMicServer;
                LinkRuntime.get().remoteMicServer = server;
            }
            // Two starts can race; the loser must not keep the microphone open.
            if (replaced != null && replaced != server) {
                LinkQuiet.bestEffort(replaced::stop);
            }

            for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                sendStarted(server, peerId);
            }

            sessions.updateSessionNotification();
            call.resolve(LinkAudioSessions.startOk(PORT));
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to start Remote Mic hosting", e);
            call.resolve(LinkAudioSessions.startFailed(e.getMessage()));
        }
    }
}
