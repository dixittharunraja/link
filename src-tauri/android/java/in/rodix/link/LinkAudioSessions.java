package in.rodix.link;

import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// Audio sessions: Audio Relay (hosting this phone's playback through AudioPlaybackCapture, or
// listening to another device's) and Remote Mic (this phone's microphone for a paired device), with
// the session notification that carries their Mute and End buttons.
//
// This class holds the @LinkMethod entry points (LinkCore's dispatcher only looks at methods
// declared on a registered feature), the session statics and the lock that guards them. The work
// lives in LinkAudioRelayHost, LinkAudioRelayListening, LinkRemoteMicHost and
// LinkSessionNotification.
final class LinkAudioSessions extends LinkFeature {
    private final LinkAudioRelayHost relayHost;
    private final LinkAudioRelayListening relayListening;
    private final LinkRemoteMicHost remoteMicHost;

    LinkAudioSessions(LinkCore core) {
        super(core);
        relayHost = new LinkAudioRelayHost(this);
        relayListening = new LinkAudioRelayListening(this);
        remoteMicHost = new LinkRemoteMicHost(this);
    }

    @Override
    void registerPackets(java.util.Map<String, LinkCore.PacketHandler> handlers) {
        handlers.put("link.audiosink.started", relayListening::handleStartedPacket);
        handlers.put("link.audiosink.ended", (deviceId, packet) -> relayListening.handleEndedPacket(deviceId));
        handlers.put("link.audiosink.query", (deviceId, packet) -> relayHost.handleQueryPacket(deviceId));
        handlers.put("link.remotemic.query", (deviceId, packet) -> remoteMicHost.handleQueryPacket(deviceId));
    }

    // Guards replacing the three session fields below. Readers copy a field into a local once;
    // anything that clears or replaces one swaps it under this lock, so a stop racing a start (or
    // two stops: End Session and the system's "Stop casting") acts on one server exactly once.
    static final Object AUDIO_LOCK = new Object();

    /** Clears LinkRuntime.get().audioSinkClient and returns what it held, but only if it holds `expected` (any
     *  client when null), so a late callback from an old client cannot drop a newer one. */
    static LinkAudioSinkClient takeAudioSinkClient(LinkAudioSinkClient expected) {
        synchronized (AUDIO_LOCK) {
            LinkAudioSinkClient current = LinkRuntime.get().audioSinkClient;
            if (current == null || (expected != null && current != expected)) return null;
            LinkRuntime.get().audioSinkClient = null;
            return current;
        }
    }

    /** The session notification's Mute or End button (ACTION_SESSION_MUTE_TOGGLE / ACTION_SESSION_END). */
    void onSessionAction(android.content.Intent intent) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        String kind = intent.getStringExtra(EXTRA_SESSION_KIND);
        boolean isEnd = ACTION_SESSION_END.equals(intent.getAction());
        if (LinkSessionNotification.KIND_AUDIOSINK_HOST.equals(kind)) {
            if (isEnd) {
                stopAudioSinkHosting();
            } else if (audioSinkServer != null) {
                audioSinkServer.setMuted(!audioSinkServer.isMuted());
            }
        } else if (LinkSessionNotification.KIND_AUDIOSINK_LISTEN.equals(kind)) {
            LinkAudioSinkClient client = isEnd ? takeAudioSinkClient(null) : LinkRuntime.get().audioSinkClient;
            if (client != null) {
                if (isEnd) client.disconnect(); else client.toggleLocalMute();
            }
        } else if (LinkSessionNotification.KIND_REMOTEMIC_HOST.equals(kind)) {
            if (isEnd) {
                remoteMicHost.stop();
            } else if (remoteMicServer != null) {
                remoteMicServer.setMuted(!remoteMicServer.isMuted());
            }
        }
        updateSessionNotification();
    }


    // Broadcast actions for the session notification's buttons; LinkCore registers its receiver
    // for these.
    public static final String ACTION_SESSION_MUTE_TOGGLE = "in.rodix.link.ACTION_SESSION_MUTE_TOGGLE";
    public static final String ACTION_SESSION_END = "in.rodix.link.ACTION_SESSION_END";
    public static final String EXTRA_SESSION_KIND = "sessionKind";

    /** {started: true, port} — the shape every start call resolves with on success. */
    static JSObject startOk(int port) {
        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("port", port);
        return ret;
    }

    /** {started: false, error} — start failures resolve rather than reject, so the UI shows why. */
    static JSObject startFailed(String error) {
        JSObject ret = new JSObject();
        ret.put("started", false);
        ret.put("error", error);
        return ret;
    }

    private static JSArray audioSinkListenersJson(LinkAudioSinkServer server) {
        JSArray arr = new JSArray();
        if (server != null) {
            for (LinkAudioSinkServer.ListenerInfo l : server.listenersSnapshot()) {
                JSObject o = new JSObject();
                o.put("id", l.id);
                o.put("label", l.label);
                arr.put(o);
            }
        }
        return arr;
    }

    private static JSArray remoteMicListenersJson(LinkRemoteMicServer server) {
        JSArray arr = new JSArray();
        if (server != null) {
            for (LinkRemoteMicServer.ListenerInfo l : server.listenersSnapshot()) {
                JSObject o = new JSObject();
                o.put("id", l.id);
                o.put("label", l.label);
                arr.put(o);
            }
        }
        return arr;
    }

    /** Blocks a listener being kicked. A paired device is stored with its IP too: guest joins are
     *  checked by IP only (mirrors desktop's block_guest_device()). */
    private void blockListener(String deviceId, String remoteAddress) {
        if (deviceId != null) {
            LinkBlocklist.add(getContext(), deviceId, core.getDeviceDisplayName(deviceId), "device", null, remoteAddress);
        } else {
            core.blockUntrustedGuest(remoteAddress, null);
        }
    }

    // ===== Audio Relay (host + listener) =====
    @LinkMethod
    public void joinAudioSinkGuest(LinkCall call) {
        String host = call.getString("host");
        if (host == null || core.deviceManager == null) {
            call.reject("Missing host, or not initialized");
            return;
        }
        relayListening.start(host, null);
        call.resolve();
    }

    @LinkMethod
    public void joinAudioSinkPaired(LinkCall call) {
        String host = call.getString("host");
        String token = call.getString("token");
        if (host == null || token == null || core.deviceManager == null) {
            call.reject("Missing host/token, or not initialized");
            return;
        }
        relayListening.start(host, token);
        call.resolve();
    }

    @LinkMethod
    public void leaveAudioSink(LinkCall call) {
        LinkAudioSinkClient client = takeAudioSinkClient(null);
        if (client != null) client.disconnect();
        LinkRuntime.get().audioSinkHostLabel = "";
        updateSessionNotification();
        call.resolve();
    }

    @LinkMethod
    public void setAudioSinkListenerVolume(LinkCall call) {
        LinkAudioSinkClient audioSinkClient = LinkRuntime.get().audioSinkClient;
        Double volume = call.getDouble("volume");
        if (audioSinkClient != null && volume != null) {
            audioSinkClient.setVolume(volume.floatValue());
        }
        call.resolve();
    }

    /** Called when the Audio Relay tab opens. A host's 'link.audiosink.started' is sent once, so
     *  a peer that opens the tab later asks for it (answered by LinkAudioRelayHost.handleQueryPacket()). */
    @LinkMethod
    public void queryAudioSinkSessions(LinkCall call) {
        if (core.deviceManager != null) {
            for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                core.deviceManager.sendTo(peerId, new LinkPacket("link.audiosink.query", new JSONObject()));
            }
        }
        call.resolve();
    }

    @LinkMethod
    public void setAudioSinkMuted(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        Boolean muted = call.getBoolean("muted");
        if (audioSinkServer != null && muted != null) audioSinkServer.setMuted(muted);
        updateSessionNotification();
        call.resolve();
    }

    @LinkMethod
    public void acceptAudioSinkGuest(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        String connId = call.getString("connId");
        if (audioSinkServer != null && connId != null) audioSinkServer.acceptGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void rejectAudioSinkGuest(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        String connId = call.getString("connId");
        if (audioSinkServer != null && connId != null) audioSinkServer.rejectGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void blockAudioSinkGuest(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        String connId = call.getString("connId");
        if (audioSinkServer != null && connId != null) {
            String remoteAddress = audioSinkServer.getPendingGuestRemoteAddress(connId);
            if (remoteAddress != null) {
                core.blockUntrustedGuest(remoteAddress, null);
            }
            audioSinkServer.rejectGuest(connId);
        }
        call.resolve();
    }

    @LinkMethod
    public void kickAudioSinkListener(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        String connId = call.getString("connId");
        if (audioSinkServer != null && connId != null) audioSinkServer.kickListener(connId);
        call.resolve();
    }

    @LinkMethod
    public void blockAudioSinkListener(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        String connId = call.getString("connId");
        if (audioSinkServer != null && connId != null) {
            LinkAudioSinkServer.ListenerBlockInfo info = audioSinkServer.getListenerBlockInfo(connId);
            if (info != null) blockListener(info.deviceId, info.remoteAddress);
            audioSinkServer.kickListener(connId);
        }
        call.resolve();
    }

    @LinkMethod
    public void getAudioSinkListeners(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        JSObject ret = new JSObject();
        ret.put("listeners", audioSinkListenersJson(audioSinkServer));
        call.resolve(ret);
    }

    // AudioSinkTab.tsx calls this on mount to restore the hosting/listening state of a running
    // session. Same shape as desktop's get_audio_sink_status command.
    @LinkMethod
    public void getAudioSinkStatus(LinkCall call) {
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        JSObject ret = new JSObject();
        ret.put("hosting", audioSinkServer != null);
        ret.put("listening", LinkRuntime.get().audioSinkClient != null);
        ret.put("hostLabel", LinkRuntime.get().audioSinkHostLabel);
        ret.put("listeners", audioSinkListenersJson(audioSinkServer));
        call.resolve(ret);
    }

    @LinkMethod
    public void endAudioSink(LinkCall call) {
        stopAudioSinkHosting();
        call.resolve();
    }

    /** Teardown shared by the End Session button and the OS "Stop casting" control. */
    private void stopAudioSinkHosting() {
        relayHost.stop(null);
    }

    /** RECORD_AUDIO is requested before the MediaProjection consent dialog, because building the
     *  capture config (AudioPlaybackCaptureConfiguration) without it throws a SecurityException. */
    @LinkMethod
    public void startAudioSink(LinkCall call) {
        if (LinkRuntime.get().audioSinkServer != null) {
            call.resolve(startOk(LinkTransport.AUDIO_RELAY_PORT));
            return;
        }
        if (getPermissionState("microphone") != app.tauri.PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call.invoke(), "onRecordAudioPermissionResult");
            return;
        }
        relayHost.launchMediaProjectionConsent(call);
    }

    // Called through LinkCore's @PermissionCallback of the same name.
    void onRecordAudioPermissionResult(Invoke invoke) {
        LinkCall call = new LinkCall(invoke);
        if (getPermissionState("microphone") != app.tauri.PermissionState.GRANTED) {
            call.resolve(startFailed("Microphone permission denied"));
            return;
        }
        relayHost.launchMediaProjectionConsent(call);
    }

    // Called through LinkCore's @ActivityCallback of the same name.
    void onMediaProjectionResult(Invoke invoke, androidx.activity.result.ActivityResult result) {
        relayHost.onMediaProjectionResult(invoke, result);
    }

    // ===== Remote Mic (host only on Android) =====
    @LinkMethod
    public void startRemoteMic(LinkCall call) {
        if (LinkRuntime.get().remoteMicServer != null) {
            call.resolve(startOk(LinkRemoteMicHost.PORT));
            return;
        }
        if (getPermissionState("microphone") != app.tauri.PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call.invoke(), "onRecordAudioPermissionResultMic");
            return;
        }
        remoteMicHost.launch(call);
    }

    // Called through LinkCore's @PermissionCallback of the same name.
    void onRecordAudioPermissionResultMic(Invoke invoke) {
        LinkCall call = new LinkCall(invoke);
        if (getPermissionState("microphone") != app.tauri.PermissionState.GRANTED) {
            call.resolve(startFailed("Microphone permission denied"));
            return;
        }
        remoteMicHost.launch(call);
    }

    // RemoteMicTab.tsx's Mute Mic button.
    @LinkMethod
    public void setRemoteMicMuted(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        Boolean muted = call.getBoolean("muted");
        if (remoteMicServer != null && muted != null) remoteMicServer.setMuted(muted);
        updateSessionNotification();
        call.resolve();
    }

    @LinkMethod
    public void acceptRemoteMicGuest(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        String connId = call.getString("connId");
        if (remoteMicServer != null && connId != null) remoteMicServer.acceptGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void rejectRemoteMicGuest(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        String connId = call.getString("connId");
        if (remoteMicServer != null && connId != null) remoteMicServer.rejectGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void blockRemoteMicGuest(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        String connId = call.getString("connId");
        if (remoteMicServer != null && connId != null) {
            String remoteAddress = remoteMicServer.getPendingGuestRemoteAddress(connId);
            if (remoteAddress != null) {
                core.blockUntrustedGuest(remoteAddress, remoteMicServer.getPendingGuestDeviceName(connId));
            }
            remoteMicServer.rejectGuest(connId);
        }
        call.resolve();
    }

    @LinkMethod
    public void kickRemoteMicListener(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        String connId = call.getString("connId");
        if (remoteMicServer != null && connId != null) remoteMicServer.kickListener(connId);
        call.resolve();
    }

    @LinkMethod
    public void blockRemoteMicListener(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        String connId = call.getString("connId");
        if (remoteMicServer != null && connId != null) {
            LinkRemoteMicServer.ListenerBlockInfo info = remoteMicServer.getListenerBlockInfo(connId);
            if (info != null) blockListener(info.deviceId, info.remoteAddress);
            remoteMicServer.kickListener(connId);
        }
        call.resolve();
    }

    @LinkMethod
    public void getRemoteMicListeners(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        JSObject ret = new JSObject();
        ret.put("listeners", remoteMicListenersJson(remoteMicServer));
        call.resolve(ret);
    }

    // RemoteMicTab.tsx calls this on mount to restore a running session, including listeners
    // that joined while the tab was closed (same shape as getRemoteMicListeners()). "streaming" is
    // whether this phone is listening to another device's mic, as on the desktop; Android only hosts
    // Remote Mic, so it is always false here.
    @LinkMethod
    public void getRemoteMicStatus(LinkCall call) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        JSObject ret = new JSObject();
        ret.put("hosting", remoteMicServer != null);
        ret.put("streaming", false);
        ret.put("listeners", remoteMicListenersJson(remoteMicServer));
        call.resolve(ret);
    }

    @LinkMethod
    public void endRemoteMic(LinkCall call) {
        remoteMicHost.stop();
        call.resolve();
    }

    /** Posts, rebuilds or cancels the session notification. Call it whenever Audio Relay hosting,
     *  Audio Relay listening or Remote Mic hosting starts, ends or changes mute state. */
    void updateSessionNotification() {
        LinkSessionNotification.update(getContext());
    }
}
