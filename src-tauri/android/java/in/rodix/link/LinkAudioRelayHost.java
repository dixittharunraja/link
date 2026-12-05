package in.rodix.link;

import in.rodix.link.util.LinkQuiet;

import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// Hosting Audio Relay: the MediaProjection consent flow, starting and stopping LinkAudioSinkServer,
// and handing paired peers their one-time join tokens. Split out of LinkAudioSessions, which keeps
// the @LinkMethod entry points (LinkCore only finds those on registered features) and the shared
// session statics and lock this class swaps under.
final class LinkAudioRelayHost {
    private static final String TAG = LinkFeature.TAG;

    private final LinkAudioSessions sessions;

    LinkAudioRelayHost(LinkAudioSessions sessions) {
        this.sessions = sessions;
    }

    /** Sends a paired peer a fresh one-time token. No "host": the receiver takes it from this
     *  connection (see LinkAudioRelayListening.handleStartedPacket). */
    private void sendStarted(LinkAudioSinkServer server, String peerId) {
        LinkCore core = sessions.core;
        String token = server.issueToken(peerId, core.getDeviceDisplayName(peerId));
        // A peer that disconnected meanwhile asks again when it opens the tab (link.audiosink.query).
        LinkQuiet.bestEffort(() -> {
            JSONObject body = new JSONObject();
            body.put("token", token);
            body.put("port", LinkTransport.AUDIO_RELAY_PORT);
            core.deviceManager.sendTo(peerId, new LinkPacket("link.audiosink.started", body));
        });
    }

    /** A peer opened its Audio Relay tab after the session started: if hosting, send it a fresh
     *  one-time token as at session start (mirrors link.audiosink.query in core/host.rs). */
    void handleQueryPacket(String deviceId) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        if (audioSinkServer == null || sessions.core.deviceManager == null) return;
        sendStarted(audioSinkServer, deviceId);
    }

    /** As stop(), but only if `only` is still the running server (any when null): an old
     *  capture's system stop callback must not end a session started after it. Shared by the End
     *  Session button and the OS "Stop casting" control. */
    void stop(LinkAudioSinkServer only) {
        LinkAudioSinkServer server;
        synchronized (LinkAudioSessions.AUDIO_LOCK) {
            server = LinkRuntime.get().audioSinkServer;
            if (server == null || (only != null && server != only)) return;
            LinkRuntime.get().audioSinkServer = null;
        }
        LinkCore core = sessions.core;
        if (core.deviceManager != null) {
            for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                core.deviceManager.sendTo(peerId, new LinkPacket("link.audiosink.ended", new JSONObject()));
            }
        }
        try {
            server.stop();
        } catch (Exception e) {
            android.util.Log.e(TAG, "Error stopping AudioSinkServer", e);
        }
        sessions.updateSessionNotification();
    }

    void launchMediaProjectionConsent(LinkCall call) {
        android.media.projection.MediaProjectionManager mgr =
            (android.media.projection.MediaProjectionManager) sessions.getContext().getSystemService(android.content.Context.MEDIA_PROJECTION_SERVICE);
        android.content.Intent intent = mgr.createScreenCaptureIntent();
        sessions.startActivityForResult(call.invoke(), intent, "onMediaProjectionResult");
    }

    void onMediaProjectionResult(Invoke invoke, androidx.activity.result.ActivityResult result) {
        LinkCall call = invoke != null ? new LinkCall(invoke) : null;
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            call.resolve(LinkAudioSessions.startFailed("Audio capture permission was not granted"));
            return;
        }
        LinkCore core = sessions.core;
        if (core.deviceManager == null) {
            call.resolve(LinkAudioSessions.startFailed("Not initialized"));
            return;
        }
        try {
            android.content.Context context = sessions.getContext();
            android.media.projection.MediaProjectionManager mgr =
                (android.media.projection.MediaProjectionManager) context.getSystemService(android.content.Context.MEDIA_PROJECTION_SERVICE);
            // The mediaProjection type is added only now, after consent and before the projection is
            // taken (Android 14 requires that order); the server ends it when it stops.
            final int fgsType = LinkForegroundService.TYPE_MEDIA_PROJECTION;
            LinkForegroundService.beginUse(fgsType);
            android.media.projection.MediaProjection projection;
            try {
                projection = mgr.getMediaProjection(result.getResultCode(), result.getData());
            } catch (RuntimeException e) {
                LinkForegroundService.endUse(fgsType);
                throw e;
            }

            LinkAudioSinkServer server = new LinkAudioSinkServer(
                context, core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), LinkTransport.AUDIO_RELAY_PORT,
                new LinkAudioSinkServer.Listener() {
                    @Override
                    public void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("pin", pin);
                        data.put("remoteAddress", remoteAddress);
                        data.put("deviceName", deviceName);
                        sessions.notifyListeners("audioSinkGuestPinPending", data);
                    }
                    @Override
                    public void onListenerJoined(String connId, String label) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        data.put("label", label);
                        sessions.notifyListeners("audioSinkListenerJoined", data);
                    }
                    @Override
                    public void onListenerLeft(String connId) {
                        JSObject data = new JSObject();
                        data.put("connId", connId);
                        sessions.notifyListeners("audioSinkListenerLeft", data);
                    }
                    @Override
                    public void onError(String message) {
                        JSObject data = new JSObject();
                        data.put("message", message);
                        sessions.notifyListeners("audioSinkError", data);
                    }
                }, idOrIp -> LinkBlocklist.isBlocked(sessions.getContext(), idOrIp));
            server.holdForegroundType(fgsType);
            server.start();

            // The OS "Stop casting" control tears down like End Session, so the UI does not keep
            // showing a dead capture as hosting.
            projection.registerCallback(new android.media.projection.MediaProjection.Callback() {
                @Override
                public void onStop() {
                    JSObject data = new JSObject();
                    data.put("message", "Capture stopped by the system");
                    sessions.notifyListeners("audioSinkError", data);
                    stop(server);
                }
            }, new android.os.Handler(android.os.Looper.getMainLooper()));

            server.startCapture(projection);
            LinkAudioSinkServer replaced;
            synchronized (LinkAudioSessions.AUDIO_LOCK) {
                replaced = LinkRuntime.get().audioSinkServer;
                LinkRuntime.get().audioSinkServer = server;
            }
            // Two consent results can land back to back; the loser must not keep capturing.
            if (replaced != null && replaced != server) {
                LinkQuiet.bestEffort(replaced::stop);
            }

            for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                sendStarted(server, peerId);
            }

            sessions.updateSessionNotification();
            call.resolve(LinkAudioSessions.startOk(LinkTransport.AUDIO_RELAY_PORT));
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to start Audio Relay hosting", e);
            call.resolve(LinkAudioSessions.startFailed(e.getMessage()));
        }
    }
}
