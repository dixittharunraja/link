package in.rodix.link;

import in.rodix.link.util.LinkExecutors;
import in.rodix.link.net.LinkPoolMerge;

// Link's Android core: the identity, LinkDeviceManager, file server, discovery, the system hooks
// (receivers, watchers, the worker and torch threads, the heartbeat) and every feature. The Android
// counterpart of desktop's core/ and commands/.
//
// One per process, started by LinkForegroundService (ensureStarted), so it runs without a screen:
// after the phone boots (LinkBootReceiver), after Android recreates the killed service, and after the
// app is swiped away. The screen only attaches to it: LinkPlugin, the Tauri plugin the WebView talks
// to, attaches on load and detaches when its activity goes. Opening and closing the app therefore never
// restarts the server or drops a connection. Events go to the attached page; with none attached they
// are dropped, and the page asks for the current state when it opens.
//
// Each feature area is a LinkFeature (LinkRemoteFiles, LinkInputRelay, LinkAudioSessions, ...) holding
// its own state, @LinkMethod handlers and packet handlers; call() and dispatchPacket() route to them.
// Split out of this class: LinkCallRouter (method and packet routing), LinkDeviceEvents (what a
// connection or pairing change does), LinkSystemHooks (receivers and the torch callback) and
// LinkActiveNotification.

import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

public class LinkCore {
    private static final String TAG = "LinkCore";
    // Key under which the Rust-side `link_call` command nests the renderer's arguments, next to
    // the "method" name (see call()).
    static final String ARGS_KEY = "args";

    private final android.content.Context appContext;
    // Renderer calls and peer packets; see LinkCallRouter.
    private final LinkCallRouter router = new LinkCallRouter();
    // What start() hooked into the system.
    private final LinkSystemHooks systemHooks = new LinkSystemHooks(this);
    // The screen, while one is open (see attach()).
    private volatile LinkPlugin page;

    /** Handles one packet type from a connected peer; see LinkCallRouter.packetHandlers. */
    interface PacketHandler {
        void handle(String deviceId, LinkPacket packet);
    }

    // The core of this process, once started.
    private static volatile LinkCore sCore;

    /** Starts the core once per process, or returns the running one. Main thread only: it registers
     *  receivers and handlers on the main looper. Called by LinkForegroundService.onCreate and by
     *  LinkPlugin.load, whichever comes first. */
    static LinkCore ensureStarted(android.content.Context context) {
        LinkCore core = sCore;
        if (core != null) return core;
        synchronized (LinkCore.class) {
            if (sCore == null) {
                core = new LinkCore(context.getApplicationContext());
                sCore = core;
                core.start();
            }
            return sCore;
        }
    }

    /** The running core, or null before it started. */
    static LinkCore get() {
        return sCore;
    }

    // Package-private: the tests build one without starting it.
    LinkCore(android.content.Context appContext) {
        this.appContext = appContext;
        features = new LinkFeature[] {
            remoteFiles = new LinkRemoteFiles(this),
            inputRelay = new LinkInputRelay(this),
            new LinkInputGuests(this),
            remoteControl = new LinkRemoteControl(this),
            new LinkWalkieTalkie(this),
            audioSessions = new LinkAudioSessions(this),
            portal = new LinkPortal(this),
            telephony = new LinkTelephonyNotifications(this),
            media = new LinkMediaVolume(this),
            connections = new LinkConnections(this),
            pairing = new LinkPairing(this),
            new LinkPairingDial(this),
            controls = new LinkDeviceControls(this),
            systemSettings = new LinkSystemSettings(this),
        };
        router.registerMethods(this);
        for (LinkFeature feature : features) router.registerMethods(feature);
        registerPackets();
        for (LinkFeature feature : features) {
            feature.registerPackets(router.packetHandlers);
            feature.registerPacketPrefixes(router.packetPrefixHandlers);
        }
    }

    private final LinkFeature[] features;
    final LinkRemoteFiles remoteFiles;
    final LinkInputRelay inputRelay;
    final LinkRemoteControl remoteControl;
    final LinkSystemSettings systemSettings;
    final LinkAudioSessions audioSessions;
    final LinkPortal portal;
    final LinkTelephonyNotifications telephony;
    final LinkMediaVolume media;
    final LinkConnections connections;
    final LinkPairing pairing;
    final LinkDeviceControls controls;

    // ---- the screen ----

    /** A screen opened: events go to it from now on. A newer screen replaces an older one. */
    void attach(LinkPlugin screen) {
        page = screen;
    }

    /** That screen went. Only the current one detaches, so a late onDestroy of an old activity does
     *  not cut off the screen that replaced it. */
    void detach(LinkPlugin screen) {
        if (page == screen) page = null;
    }

    /** Whether a screen is open to answer a prompt (a pairing request). */
    boolean hasPage() {
        return page != null;
    }

    /** The screen's activity, or null with none open. Only renderer calls use it, and those come from an open screen. */
    android.app.Activity activity() {
        LinkPlugin screen = page;
        return screen != null ? screen.activity() : null;
    }

    /** Sends an event to the open screen; dropped with none (the screen asks for the state when it opens). */
    void trigger(String event, JSObject data) {
        LinkPlugin screen = page;
        if (screen != null) screen.send(event, data);
    }

    void startActivityForResultFor(Invoke invoke, android.content.Intent intent, String callbackName) {
        LinkPlugin screen = page;
        if (screen != null) screen.startActivityForResultFor(invoke, intent, callbackName);
        else invoke.reject("Open Link to do this");
    }

    void requestPermissionFor(String alias, Invoke invoke, String callbackName) {
        LinkPlugin screen = page;
        if (screen != null) screen.requestPermissionFor(alias, invoke, callbackName);
        else invoke.reject("Open Link to do this");
    }

    app.tauri.PermissionState getPermissionState(String alias) {
        LinkPlugin screen = page;
        return screen != null ? screen.permissionState(alias) : app.tauri.PermissionState.DENIED;
    }

    void call(Invoke invoke) {
        router.call(invoke);
    }

    // Packet types this class handles itself; the features add theirs in registerPackets().
    private void registerPackets() {
        java.util.Map<String, PacketHandler> h = router.packetHandlers;
        // The peer's UI reloaded and asks for this device's full state (the receiving side of
        // resyncDevices; mirrors desktop's core/host.rs).
        h.put("link.resync.request", (deviceId, packet) -> sendInitialSync(deviceId));
        h.put(LinkClipboard.PACKET_TYPE_CLIPBOARD, localState::handleClipboardPacket);
        h.put(LinkClipboard.PACKET_TYPE_CLIPBOARD_CONNECT, localState::handleClipboardPacket);
        h.put(LinkClipboard.PACKET_TYPE_CLIPBOARD_FILE, localState::handleClipboardPacket);
        router.packetPrefixHandlers.put("link.share.", (deviceId, packet) -> LinkShare.handlePacket(getContext(), deviceManager, deviceId, packet));
    }

    void dispatchPacket(String deviceId, LinkPacket packet) {
        router.dispatchPacket(deviceId, packet);
    }

    // Long-lived objects (servers, receivers, the features) hold the application context, never an
    // Activity, which the system recreates and must be free to collect.
    android.content.Context getContext() {
        return appContext;
    }

    /** The application context, for anything that outlives the screen. */
    android.content.Context appContext() {
        return appContext;
    }

    private void notifyListeners(String event, JSObject data) {
        effects.emit(event, data);
    }

    /** notifyListeners for the feature classes. */
    void emit(String event, JSObject data) {
        effects.emit(event, data);
    }

    // What paired devices' packets act through (see LinkEffects); replaced by local tests.
    LinkEffects effects = new LinkAndroidEffects(this);

    // Capability keys live in LinkCapabilitiesSchema.java.

    // Feature switch for plugin wiring in this file; a plugin not listed here is not wired up.
    // Features that are always available (rename, ring, Speed Test, ...) are not gated.
    private static final java.util.Set<String> ENABLED_PLUGINS = new java.util.HashSet<>(java.util.Arrays.asList(
        "Clipboard", "Battery", "Flashlight", "DND", "Lock", "Notification", "RunCommand",
        "Presenter", "Digitizer", "Touchpad", "Telephony", "MPRIS", "Joystick", "RemoteControl"
    ));
    // Package-private so LinkSendClipboard can use it.
    static boolean isEnabled(String name) {
        return ENABLED_PLUGINS.contains(name);
    }

    // Sends a state update to every connected trusted peer that holds permKey. Mirrors desktop's
    // broadcast_permitted() in core/host.rs.
    void broadcastToPermittedPeers(String permKey, LinkPacket packet) {
        for (String peerId : deviceManager.trustedConnectedDeviceIds()) {
            if (!LinkDevicePermissions.check(getContext(), peerId, permKey)) continue;
            deviceManager.sendTo(peerId, packet);
        }
    }

    LinkIdentity.Identity myIdentity;
    LinkDeviceManager deviceManager;
    // "Connect over the internet"; made once the Link server is up, since a tunnel ends in it.
    volatile LinkInternet internet;
    LinkSettings settings;
    // Clipboard, battery and the snapshot a peer gets on connect; see LinkLocalState.
    private final LinkLocalState localState = new LinkLocalState(this);
    LinkFsServer fsServer;
    // Files shared to "File Transfer (Link)" (see MainActivity), waiting for the page to take them.
    private static final java.util.List<String> sPendingSharedFiles = new java.util.ArrayList<>();

    // Events from code without a reference to the core (long-lived servers, MainActivity).
    static void emitStatic(String event, JSObject data) {
        LinkCore core = sCore;
        if (core != null) core.notifyListeners(event, data);
    }

    /** Called by MainActivity with the content:// URIs of files shared in; the page is told and fetches them. */
    static void deliverSharedFiles(java.util.List<String> uris) {
        synchronized (sPendingSharedFiles) {
            sPendingSharedFiles.addAll(uris);
        }
        emitStatic("sharedFiles", new JSObject());
    }

    /** The page asks once at startup for the system bars' size (see MainActivity.watchSystemInsets). */
    @LinkMethod
    public void getSystemInsets(LinkCall call) {
        call.resolve(insetsObject(MainActivity.systemInsets()));
    }

    /** Tells the page the system bars changed size (rotation, switching gesture and button navigation). */
    static void emitSystemInsets(int[] insets) {
        emitStatic("systemInsets", insetsObject(insets));
    }

    private static JSObject insetsObject(int[] insets) {
        JSObject o = new JSObject();
        o.put("top", insets[0]);
        o.put("right", insets[1]);
        o.put("bottom", insets[2]);
        o.put("left", insets[3]);
        return o;
    }

    @LinkMethod
    public void takePendingSharedFiles(LinkCall call) {
        JSArray uris = new JSArray();
        synchronized (sPendingSharedFiles) {
            for (String uri : sPendingSharedFiles) uris.put(uri);
            sPendingSharedFiles.clear();
        }
        JSObject ret = new JSObject();
        ret.put("uris", uris);
        call.resolve(ret);
    }

    /** "Start with the phone" (Settings > This phone): whether LinkBootReceiver starts Link after a reboot. */
    @LinkMethod
    public void getStartAtBoot(LinkCall call) {
        JSObject ret = new JSObject();
        ret.put("enabled", LinkSettings.startsAtBoot(getContext()));
        call.resolve(ret);
    }

    @LinkMethod
    public void setStartAtBoot(LinkCall call) {
        LinkSettings.setStartsAtBoot(getContext(), call.getBoolean("enabled", true));
        call.resolve();
    }

    // Call-state handling (contact lookups, photo encoding), media-session reads and volume
    // broadcasts run on this thread rather than the main thread that also draws the UI.
    final android.os.HandlerThread workerThread = startWorkerThread();
    private static android.os.HandlerThread startWorkerThread() {
        android.os.HandlerThread thread = new android.os.HandlerThread("link-core-worker");
        thread.start();
        return thread;
    }
    // Some devices send the first RINGING broadcast without EXTRA_INCOMING_NUMBER and a second one
    // with it moments later; telephonyReceiver delays briefly so peers do not flash
    // "Unknown Caller" first.
    final android.os.Handler telephonyHandler = new android.os.Handler(workerThread.getLooper());

    static final int NOTIFICATION_ID = 9991; // package-visible: shared with LinkForegroundService

    /** Registers a receiver for as long as the process lives. flags33 is the
     *  ContextCompat.RECEIVER_EXPORTED/NOT_EXPORTED flag, or 0 for system broadcasts (see LinkSystemHooks). */
    void registerSystemReceiver(android.content.BroadcastReceiver receiver, android.content.IntentFilter filter, int flags33) {
        systemHooks.registerReceiver(receiver, filter, flags33);
    }

    // The heartbeat pass (LinkHeartbeat) and the housekeeping that rides on it, on the shared timer
    // thread rather than the main looper. It reschedules itself for when the next connection needs a
    // look: every 25 s on an idle phone, every 4 s while a session runs, and at least every
    // REDIAL_EVERY_MS while a paired device is missing (LinkConnections.redialMissingIfDue).
    private static final long HEARTBEAT_MIN_DELAY_MS = 1_000;
    private final Object heartbeatLock = new Object();
    private java.util.concurrent.ScheduledFuture<?> heartbeatFuture;
    private long heartbeatDueAt;

    private void scheduleHeartbeat(long delayMs) {
        synchronized (heartbeatLock) {
            long dueAt = android.os.SystemClock.elapsedRealtime() + delayMs;
            if (heartbeatFuture != null && !heartbeatFuture.isDone()) {
                if (heartbeatDueAt <= dueAt) return;
                heartbeatFuture.cancel(false);
            }
            heartbeatDueAt = dueAt;
            heartbeatFuture = LinkExecutors.timer().schedule(this::heartbeatTick, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS);
        }
    }

    private void heartbeatTick() {
        long next = LinkHeartbeat.IDLE_INTERVAL_MS;
        try {
            LinkDeviceManager manager = deviceManager;
            if (manager != null) {
                next = manager.runHeartbeatCycle();
                LinkSessions.tick();
                connections.updateDiscoveryPace();
                if (connections.redialMissingIfDue()) next = Math.min(next, LinkConnections.REDIAL_EVERY_MS);
                LinkShareShortcuts.refreshShortcutsIfChanged(getContext(), manager);
            }
        } catch (Exception e) {
            android.util.Log.e(TAG, "Heartbeat pass failed", e);
        }
        synchronized (heartbeatLock) {
            heartbeatFuture = null;
        }
        scheduleHeartbeat(Math.max(HEARTBEAT_MIN_DELAY_MS, Math.min(next, LinkHeartbeat.IDLE_INTERVAL_MS)));
    }

    // Builds and starts everything, once per process (see ensureStarted). A failing part is logged and
    // the rest still starts.
    private void start() {
        android.util.Log.i(TAG, "start() starting");
        try {
            // Keeps the process and its sockets alive without a screen. When the service itself
            // started the core it is already running, and asking again from the background could be refused.
            if (!LinkForegroundService.isRunning()) {
                try {
                    androidx.core.content.ContextCompat.startForegroundService(
                        getContext(), new android.content.Intent(getContext(), LinkForegroundService.class));
                } catch (Exception e) {
                    android.util.Log.e(TAG, "Failed to start LinkForegroundService", e);
                }
            }

            myIdentity = LinkIdentity.loadOrCreate(getContext(), LinkCapabilitiesSchema.CAPABILITIES, LinkCapabilitiesSchema.CAPABILITIES);
            android.util.Log.i(TAG, "identity loaded: " + myIdentity.deviceId + " / " + myIdentity.deviceName);
            LinkTls.TlsIdentity tls = LinkTls.loadOrCreate(getContext(), myIdentity.deviceId);
            android.util.Log.i(TAG, "tls identity loaded");
            LinkTrustStore trustStore = LinkTrustStore.getInstance(getContext());
            // Devices paired before the setup step existed keep the access they had (runs once).
            java.util.List<String> trustedIds = new java.util.ArrayList<>();
            for (LinkTrustStore.TrustedDevice d : trustStore.list()) trustedIds.add(d.deviceId);
            LinkDevicePermissions.migrateExistingDevices(getContext(), trustedIds);

            try {
                fsServer = new LinkFsServer(getContext(), tls.certificate, tls.privateKey, LinkTransport.LINK_PORT + 2);
                fsServer.start();
                LinkRuntime.get().fsServer = fsServer;
                android.util.Log.i(TAG, "FS Server started on port " + (LinkTransport.LINK_PORT + 2));
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to start FS Server", e);
            }

            // A second guest presenting a tool QR code's token after it was used is reported like a second pairing.
            LinkGuestAccess.setConflictListener(name -> {
                JSObject data = new JSObject();
                data.put("deviceName", name);
                notifyListeners("pairingBlocked", data);
            });

            deviceManager = new LinkDeviceManager(myIdentity, tls.certificate, tls.privateKey,
                    trustStore, new LinkDeviceEvents(this, trustStore));
            deviceManager.setBlockedCheck(id -> LinkBlocklist.isBlocked(getContext(), id));
            controls.speedTest = new LinkSpeedTest(deviceManager);

            localState.watchBattery();
            localState.watchClipboard();

            telephony.watchNotificationsAndCalls();

            systemHooks.watchSessionActions();

            try {
                deviceManager.startServer(LinkTransport.LINK_PORT);
                android.util.Log.i(TAG, "server started on port " + LinkTransport.LINK_PORT);
                if (internet != null) internet.stop();
                internet = new LinkInternet(this, tls.certificate, tls.privateKey);
                internet.restart();
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to start server on port " + LinkTransport.LINK_PORT, e);
            }

            inputRelay.startInputUdpServer();

            connections.startDiscovery(tls);

            media.watchVolume();

            systemHooks.watchTorch();
            systemHooks.watchDnd();
            systemHooks.watchLock();

            media.watchMediaSessions();
            // A session starting shortens the interval at once, not at the next idle pass.
            LinkSessions.setOnBecameActive(() -> scheduleHeartbeat(HEARTBEAT_MIN_DELAY_MS));
            scheduleHeartbeat(HEARTBEAT_MIN_DELAY_MS);

            // The notification's "Send Clipboard" action is handled by LinkSendClipboard (see
            // LinkActiveNotification).

            showActiveNotification();

            LinkRuntime.get().deviceManager = deviceManager;
            LinkShareShortcuts.refreshShortcuts(getContext(), deviceManager);
        } catch (Exception e) {
            android.util.Log.e(TAG, "start() failed gracefully", e);
        }
    }

    /** The app came to the front (LinkPlugin.onResume). */
    void onAppResumed() {
        notifyListeners("appResumed", new JSObject());
        // Notification access may have just been granted in Settings.
        media.watchMediaSessions();
        if (connections.discoveryWatcher != null) {
            // Hear other devices while the app is open, even with every paired device connected.
            connections.discoveryWatcher.listenFor(LinkConnections.LISTEN_WHILE_IN_USE_MS);
            connections.discoveryWatcher.broadcastNow();
        }
        connections.attemptTrustedReconnectsAsync();
    }

    /** Peer display name for labeling Audio Relay/Remote Mic listeners. Those servers have no
     *  trust-store access, so the name is passed to issueToken(). */
    String getDeviceDisplayName(String deviceId) {
        try {
            LinkTrustStore.TrustedDevice dev = LinkTrustStore.getInstance(getContext()).get(deviceId);
            if (dev != null && dev.deviceName != null) return dev.deviceName;
        } catch (Exception ignored) {
            // Inline rather than LinkQuiet: the fallback below is the answer when the store cannot be read.
        }
        return deviceId;
    }

    /** Blocks a guest of an untrusted tool (mirrors block_guest() in core/guest.rs). If the IP
     *  belongs to a paired or discovered device, it is blocked by deviceId with its real name and
     *  type, so the entry matches one made from a pairing request; otherwise by IP. */
    void blockUntrustedGuest(String remoteAddress, String selfReportedName) {
        String cleanIp = LinkPoolMerge.bareIp(remoteAddress);
        if (cleanIp == null) return;

        String pairedId = deviceManager != null ? deviceManager.deviceIdForAddress(cleanIp) : null;
        if (pairedId != null) {
            String name = getDeviceDisplayName(pairedId);
            LinkBlocklist.add(getContext(), pairedId, name != null ? name : (selfReportedName != null ? selfReportedName : "Guest (" + cleanIp + ")"), "device", null, cleanIp);
            return;
        }

        for (JSObject peer : LinkConnections.sDiscoveredPeers.values()) {
            if (cleanIp.equals(peer.getString("ipAddress"))) {
                String deviceId = peer.getString("deviceId");
                String deviceName = peer.getString("deviceName");
                String deviceType = peer.getString("deviceType");
                LinkBlocklist.add(getContext(), deviceId, deviceName != null ? deviceName : (selfReportedName != null ? selfReportedName : "Guest (" + cleanIp + ")"), "device", deviceType, cleanIp);
                return;
            }
        }

        LinkBlocklist.add(getContext(), cleanIp, selfReportedName != null ? selfReportedName : "Guest (" + cleanIp + ")", "ip");
    }

    /** What a peer gets when it connects or its UI asks again; see LinkLocalState. */
    void sendInitialSync(String deviceId) {
        localState.sendInitialSync(deviceId);
    }

    private void showActiveNotification() {
        LinkActiveNotification.show(getContext());
    }

}
