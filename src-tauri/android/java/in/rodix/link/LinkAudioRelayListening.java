package in.rodix.link;

import app.tauri.plugin.JSObject;

// Listening to another device's Audio Relay: starting LinkAudioSinkClient and forwarding its
// callbacks to the UI, plus the paired host's started/ended packets. Split out of
// LinkAudioSessions, which keeps the @LinkMethod entry points and the shared statics and lock.
final class LinkAudioRelayListening {
    private final LinkAudioSessions sessions;

    LinkAudioRelayListening(LinkAudioSessions sessions) {
        this.sessions = sessions;
    }

    void handleStartedPacket(String deviceId, LinkPacket packet) {
        String token = packet.body.optString("token", null);
        // The host address comes from the sender's connection, not the packet: the sender only
        // knows this device's address on the link, not the one this device should dial.
        LinkCore core = sessions.core;
        String host = core.deviceManager != null ? core.deviceManager.remoteAddressOf(deviceId) : null;
        if (token == null || host == null) return;
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        data.put("token", token);
        data.put("host", host);
        sessions.notifyListeners("audioSinkPairedSessionStarted", data);
    }

    void handleEndedPacket(String deviceId) {
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        sessions.notifyListeners("audioSinkPairedSessionEnded", data);
    }

    /** A null token joins as a guest (PIN confirmation); a token joins as a paired device. Both
     *  use LinkAudioSinkClient against the same relay server. */
    void start(String host, String token) {
        // The listener's end callbacks clear the field only while it still holds this client.
        final LinkAudioSinkClient[] self = new LinkAudioSinkClient[1];
        self[0] = new LinkAudioSinkClient(sessions.getContext(), new LinkAudioSinkClient.Listener() {
            @Override
            public void onPinComputed(String pin) {
                if (LinkRuntime.get().audioSinkClient != self[0]) return; // a replaced client stays silent
                JSObject data = new JSObject();
                data.put("pin", pin);
                sessions.notifyListeners("audioSinkPinComputed", data);
            }

            @Override
            public void onAdmitted(String hostName) {
                if (LinkRuntime.get().audioSinkClient != self[0]) return; // a replaced client stays silent
                LinkRuntime.get().audioSinkHostLabel = hostName != null ? hostName : "";
                sessions.updateSessionNotification();
                JSObject data = new JSObject();
                data.put("hostName", hostName);
                sessions.notifyListeners("audioSinkAdmitted", data);
            }

            @Override
            public void onFormat(int sampleRate, int channels, int bitsPerSample, boolean isFloat) {
                if (LinkRuntime.get().audioSinkClient != self[0]) return; // a replaced client stays silent
                JSObject data = new JSObject();
                data.put("sampleRate", sampleRate);
                data.put("channels", channels);
                data.put("bitsPerSample", bitsPerSample);
                data.put("isFloat", isFloat);
                sessions.notifyListeners("audioSinkFormat", data);
            }

            @Override
            public void onHostMuted(boolean muted) {
                if (LinkRuntime.get().audioSinkClient != self[0]) return; // a replaced client stays silent
                JSObject data = new JSObject();
                data.put("muted", muted);
                sessions.notifyListeners("audioSinkHostMuted", data);
            }

            @Override
            public void onEnded() {
                // Clear the static so getAudioSinkStatus reports listening:false after a kick or
                // host end.
                if (LinkAudioSessions.takeAudioSinkClient(self[0]) == null) return;
                LinkRuntime.get().audioSinkHostLabel = "";
                sessions.updateSessionNotification();
                sessions.notifyListeners("audioSinkEnded", new JSObject());
            }

            @Override
            public void onClosed(String reason) {
                if (LinkAudioSessions.takeAudioSinkClient(self[0]) == null) return;
                LinkRuntime.get().audioSinkHostLabel = "";
                sessions.updateSessionNotification();
                JSObject data = new JSObject();
                data.put("reason", reason);
                sessions.notifyListeners("audioSinkClosed", data);
            }

            @Override
            public void onError(String message) {
                if (LinkRuntime.get().audioSinkClient != self[0]) return; // a replaced client stays silent
                JSObject data = new JSObject();
                data.put("message", message);
                sessions.notifyListeners("audioSinkError", data);
            }

            @Override
            public void onStats(long latencyMs, int bufferMs, int underruns, int dropped, boolean clockSynced) {
                if (LinkRuntime.get().audioSinkClient != self[0]) return; // a replaced client stays silent
                JSObject data = new JSObject();
                data.put("latencyMs", latencyMs);
                data.put("bufferMs", bufferMs);
                data.put("underruns", underruns);
                data.put("dropped", dropped);
                data.put("clockSynced", clockSynced);
                sessions.notifyListeners("audioSinkStats", data);
            }
        });
        LinkAudioSinkClient old;
        synchronized (LinkAudioSessions.AUDIO_LOCK) {
            old = LinkRuntime.get().audioSinkClient;
            LinkRuntime.get().audioSinkClient = self[0];
        }
        if (old != null) old.disconnect();
        LinkCore core = sessions.core;
        self[0].connect(host, LinkTransport.AUDIO_RELAY_PORT, core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), token, core.myIdentity != null ? core.myIdentity.deviceName : "Guest");
    }
}
