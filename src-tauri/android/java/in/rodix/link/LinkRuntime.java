package in.rodix.link;

// The running sessions (guest, audio, portal, remote control) and servers, in one process-wide owner instead of
// statics scattered over the feature classes. LinkCore itself is one per process (LinkCore.ensureStarted).
// Each feature still guards its own fields with its own lock (AUDIO_LOCK, JOYSTICK_LOCK, ...), reading a field
// into a local once.
final class LinkRuntime {
    private static final LinkRuntime INSTANCE = new LinkRuntime();

    static LinkRuntime get() {
        return INSTANCE;
    }

    volatile LinkAudioSinkClient audioSinkClient;
    volatile String audioSinkHostLabel = "";
    volatile LinkAudioSinkServer audioSinkServer;
    volatile LinkRemoteMicServer remoteMicServer;
    volatile LinkJoystickServer joystickServer;
    volatile LinkJoystickClient joystickClient;
    volatile LinkInputGuestServer inputGuestServer;
    volatile LinkInputGuestClient inputGuestClient;
    volatile LinkDeviceManager deviceManager;
    volatile LinkFsServer fsServer;
    volatile LinkFileTransferServer portalTransferServer;
    volatile LinkWebShare portalWebServer;
    volatile LinkFileTransferClient portalTransferClient;
    volatile LinkRemoteControlServer remoteControlServer;
    volatile LinkWalkieTalkieServer walkieGuestServer;
    volatile LinkWalkieTalkieClient walkieGuestClient;

    private LinkRuntime() {
    }
}
