package in.rodix.link;

import in.rodix.link.security.LinkPolicy;

import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// Remote control and camera hosting: this phone's screen (after the MediaProjection consent) or its
// camera streamed to a paired device through LinkRemoteControlServer, the WebRTC signaling for it,
// and the viewer's taps, swipes and keys injected through LinkAccessibilityService.
final class LinkRemoteControl extends LinkFeature {
    LinkRemoteControl(LinkCore core) {
        super(core);
    }

    @Override
    void registerPackets(java.util.Map<String, LinkCore.PacketHandler> handlers) {
        handlers.put("link.remotecontrol.signal", this::handleRemoteControlSignalPacket);
        handlers.put("link.remotecontrol.input", this::handleRemoteControlInputPacket);
    }

    // Read by packet threads, the call pool and the main thread. Callers read it once into a local
    // (current()) and replace it only through replaceServer()/stopIfTarget(), so a check and the act
    // that follows always see the same server.
    private static final Object SERVER_LOCK = new Object();

    static LinkRemoteControlServer current() {
        return LinkRuntime.get().remoteControlServer;
    }

    /** Installs next (or null) and stops the server it replaces. The old one is stopped outside the
     *  lock because tearing down WebRTC and the projection can take a while. */
    static void replaceServer(LinkRemoteControlServer next) {
        LinkRemoteControlServer old;
        synchronized (SERVER_LOCK) {
            old = LinkRuntime.get().remoteControlServer;
            LinkRuntime.get().remoteControlServer = next;
        }
        if (old != null && old != next) old.stop();
    }

    /** Stops the running server if it serves targetId; reason is passed to the viewer when not null. */
    static void stopIfTarget(String targetId, String reason) {
        LinkRemoteControlServer old;
        synchronized (SERVER_LOCK) {
            old = LinkRuntime.get().remoteControlServer;
            if (old == null || targetId == null || !targetId.equals(old.getTargetDeviceId())) return;
            LinkRuntime.get().remoteControlServer = null;
        }
        if (reason != null) old.stop(reason); else old.stop();
    }

    /** A signal from a paired device; deviceId is the id its authenticated connection identified as. */
    void handleRemoteControlSignalPacket(String deviceId, LinkPacket packet) {
        // Paired ids are validated on connect and never carry the guest prefix; a guest's signals come
        // through handleGuestSignalPacket, so an id that looks like a guest's here is forged.
        if (deviceId == null || deviceId.startsWith(LinkRemoteControlServer.GUEST_PREFIX)) return;
        handleSignal(deviceId, packet);
    }

    /** A signal an unpaired guest sent over its input-guest socket. */
    void handleGuestSignalPacket(String remoteAddress, LinkPacket packet) {
        if (!LinkPolicy.guestMayRemoteControl(LinkInputGuests.admittedGuestMode(remoteAddress))) {
            android.util.Log.i(TAG, "Blocked a remote control signal from a guest not admitted for remote control");
            return;
        }
        handleSignal(LinkRemoteControlServer.GUEST_PREFIX + remoteAddress, packet);
    }

    /** Whether senderId may start (or restart) a stream of this kind: a paired device needs the
     *  per-device permission; an admitted remote-control guest was let in by the owner's accept. */
    private boolean mayHost(String senderId, boolean camera) {
        if (senderId == null) return false;
        if (senderId.startsWith(LinkRemoteControlServer.GUEST_PREFIX)) {
            // The prefix only routes the look-up: the guest registry decides.
            String address = senderId.substring(LinkRemoteControlServer.GUEST_PREFIX.length());
            return !camera && LinkPolicy.guestMayRemoteControl(LinkInputGuests.admittedGuestMode(address));
        }
        return LinkDevicePermissions.check(getContext(), senderId, camera ? "camera" : "remotecontrol");
    }

    private void handleSignal(String senderId, LinkPacket packet) {
        if (packet.body == null) return;
        String type = packet.body.optString("type");
        LinkRemoteControlServer server = current();
        boolean running = server != null && server.isRunning();
        boolean fromViewer = running && senderId.equals(server.getTargetDeviceId());
        if (running) {
            boolean permitted = !"request".equals(type) || mayHost(senderId, server.isCameraMode());
            if (LinkPolicy.acceptRemoteControlSignal(senderId, server.getTargetDeviceId(), type, permitted)) {
                server.handleRemoteSignal(packet.body);
            }
        }
        // The UI answers "request" with the consent dialog (or the camera) and "stop" by ending the
        // stream. Neither may come from a device that is not allowed to host, or that is not the one
        // being streamed to while a stream runs; otherwise any paired device could raise prompts or
        // end someone else's session. Everything else is for this phone's own viewer screens.
        if ("request".equals(type)) {
            if (running && !fromViewer) return;
            if (!mayHost(senderId, "camera".equals(packet.body.optString("source")))) {
                android.util.Log.i(TAG, "Blocked a remote control request from " + senderId + " (permission off)");
                sendDenied(senderId);
                return;
            }
        } else if ("stop".equals(type) && running && !fromViewer) {
            return;
        }
        JSObject data = new JSObject();
        data.put("deviceId", senderId);
        try {
            data.put("signal", new JSObject(packet.body.toString()));
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed parsing remote control signal json", e);
        }
        notifyListeners("remoteControlSignalReceived", data);
    }

    // Tells a refused viewer at once, as the UI would after a declined dialog, so it does not wait out its timeout.
    private void sendDenied(String senderId) {
        if (core.deviceManager == null) return;
        try {
            // A guest's stand-in id is registered as a virtual peer, so sendTo reaches its socket too.
            core.deviceManager.sendTo(senderId, new LinkPacket("link.remotecontrol.signal", new JSONObject().put("type", "denied")));
        } catch (Exception ignored) {
            // The viewer may already have gone; it then times out on its own.
        }
    }

    /** Ends a running stream whose viewer (a paired device) no longer holds the switch for it.
     *  Called whenever permissions are saved. */
    void enforcePermissions() {
        LinkRemoteControlServer server = current();
        if (server == null || !server.isRunning()) return;
        String target = server.getTargetDeviceId();
        if (target == null || target.startsWith(LinkRemoteControlServer.GUEST_PREFIX)) return;
        if (!mayHost(target, server.isCameraMode())) {
            android.util.Log.i(TAG, "Stopping the stream to " + target + ": its permission was turned off");
            stopIfTarget(target, "denied");
        }
    }

    /** Input from a paired device. */
    void handleRemoteControlInputPacket(String deviceId, LinkPacket packet) {
        if (deviceId == null || deviceId.startsWith(LinkRemoteControlServer.GUEST_PREFIX)) return;
        LinkRemoteControlServer server = current();
        boolean streaming = server != null && server.isRunning();
        if (!LinkPolicy.acceptRemoteControlInput(deviceId,
                LinkDevicePermissions.check(getContext(), deviceId, "remotecontrol"),
                streaming, streaming && server.isCameraMode(), streaming ? server.getTargetDeviceId() : null)) {
            android.util.Log.i(TAG, "Blocked Remote Control input from " + deviceId + " (switch off, or not the viewer of a running screen session)");
            return;
        }
        core.effects.injectRemoteControl(packet.getBody());
    }

    /** Input an unpaired guest sent over its socket. Only a guest admitted for remote control, and
     *  only while it is the one watching the screen, may tap and type: a touchpad or presenter guest
     *  joined for something narrower. */
    void handleGuestInputPacket(String remoteAddress, LinkPacket packet) {
        LinkRemoteControlServer server = current();
        String viewer = server != null && server.isRunning() ? server.getTargetDeviceId() : null;
        if (!LinkPolicy.guestMayRemoteControl(LinkInputGuests.admittedGuestMode(remoteAddress))
                || !(LinkRemoteControlServer.GUEST_PREFIX + remoteAddress).equals(viewer)) {
            android.util.Log.i(TAG, "Blocked remote control input from a guest that is not the remote control viewer");
            return;
        }
        core.effects.injectRemoteControl(packet.getBody());
    }

    /** Performs one remote-control input; callers have checked the sender (LinkAndroidEffects). */
    void injectInputNow(org.json.JSONObject body) {
        LinkAccessibilityService service = LinkAccessibilityService.getInstance();
        if (service == null || body == null) return;

        try {
            String action = body.optString("action");
            // The picture the viewer sees is the whole physical screen, so its 0..1 positions map onto that.
            int[] screen = LinkRemoteControlServer.realScreenSize(getContext());

            if ("tap".equals(action) || "click".equals(action)) {
                double nx = body.optDouble("x", 0.5);
                double ny = body.optDouble("y", 0.5);
                float px = (float) (nx * screen[0]);
                float py = (float) (ny * screen[1]);
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                    service.injectTap(px, py);
                });
            } else if ("scroll".equals(action) || "swipe".equals(action)) {
                double sx = body.optDouble("startX", 0.5) * screen[0];
                double sy = body.optDouble("startY", 0.5) * screen[1];
                double ex = body.optDouble("endX", 0.5) * screen[0];
                double ey = body.optDouble("endY", 0.5) * screen[1];
                long dur = body.optLong("duration", 100);
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                    service.injectScroll((float) sx, (float) sy, (float) ex, (float) ey, dur);
                });
            } else if ("text".equals(action)) {
                String text = body.optString("text", "");
                LinkRemoteInput.injectText(text);
            } else if ("key".equals(action)) {
                String key = body.optString("key", "");
                LinkRemoteInput.injectSpecialKey(getContext(), key);
            }
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed handling remote control input packet", e);
        }
    }

    // ===== Remote Control =====
    @LinkMethod
    public void sendRemoteControlSignal(LinkCall call) {
        String deviceId = call.getString("deviceId");
        JSObject signalObj = call.getObject("signal");
        if (deviceId == null || signalObj == null || core.deviceManager == null) {
            call.reject("Missing arguments");
            return;
        }
        try {
            JSONObject body = new JSONObject(signalObj.toString());
            core.deviceManager.sendTo(deviceId, new LinkPacket("link.remotecontrol.signal", body));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @LinkMethod
    public void sendRemoteControlInput(LinkCall call) {
        String deviceId = call.getString("deviceId");
        JSObject inputObj = call.getObject("input");
        if (deviceId == null || inputObj == null || core.deviceManager == null) {
            call.reject("Missing arguments");
            return;
        }
        try {
            JSONObject body = new JSONObject(inputObj.toString());
            core.deviceManager.sendTo(deviceId, new LinkPacket("link.remotecontrol.input", body));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    // Set on the call pool, read in the activity result on the main thread.
    private volatile String pendingRemoteControlDeviceId = null;

    @LinkMethod
    public void requestRemoteControlHost(LinkCall call) {
        String deviceId = call.getString("deviceId");
        android.util.Log.i(TAG, "requestRemoteControlHost called for device: " + deviceId);
        // Checked here as well as on the incoming signal, so the consent dialog can only ever start a
        // stream to a device that is allowed one.
        if (!mayHost(deviceId, false)) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", "Remote control is off for this device");
            call.resolve(ret);
            return;
        }

        LinkRemoteControlServer running = current();
        if (running != null && running.isRunning()) {
            // Resuming is only for the device already watching; another one would be told "granted"
            // and then get nothing, since the stream keeps going to its own viewer.
            boolean same = deviceId.equals(running.getTargetDeviceId());
            android.util.Log.i(TAG, same ? "Remote control host is already running, resuming active session without re-prompting"
                    : "Remote control host is busy with another device");
            JSObject ret = new JSObject();
            ret.put("granted", same);
            if (!same) ret.put("error", "Already sharing with another device");
            call.resolve(ret);
            return;
        }
        pendingRemoteControlDeviceId = deviceId;

        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            try {
                launchMediaProjectionConsentForRemoteControl(call);
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed launching MediaProjection consent for remote control", e);
                JSObject ret = new JSObject();
                ret.put("granted", false);
                ret.put("error", e.getMessage());
                call.resolve(ret);
            }
        });
    }

    private void launchMediaProjectionConsentForRemoteControl(LinkCall call) {
        android.media.projection.MediaProjectionManager mgr =
            (android.media.projection.MediaProjectionManager) getContext().getSystemService(android.content.Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            android.util.Log.e(TAG, "MediaProjectionManager is null");
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", "MediaProjectionManager unavailable");
            call.resolve(ret);
            return;
        }
        android.content.Intent intent = mgr.createScreenCaptureIntent();
        startActivityForResult(call.invoke(), intent, "onMediaProjectionResultRemoteControl");
    }

    // Called through LinkCore's @ActivityCallback of the same name.
    void onMediaProjectionResultRemoteControl(Invoke invoke, androidx.activity.result.ActivityResult result) {
        LinkCall call = invoke != null ? new LinkCall(invoke) : null;
        if (call == null) return;
        android.util.Log.i(TAG, "onMediaProjectionResultRemoteControl: resultCode=" + result.getResultCode());
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", "Screen capture permission was denied");
            call.resolve(ret);
            return;
        }

        try {
            replaceServer(null);

            android.media.projection.MediaProjectionManager mgr =
                (android.media.projection.MediaProjectionManager) getContext().getSystemService(android.content.Context.MEDIA_PROJECTION_SERVICE);
            // The mediaProjection type is added only now, after consent and before the projection
            // is taken (Android 14 requires that order); the server drops it when the stream ends.
            final int fgsType = LinkForegroundService.TYPE_MEDIA_PROJECTION;
            LinkForegroundService.beginUse(fgsType);
            android.media.projection.MediaProjection projection;
            try {
                projection = mgr.getMediaProjection(result.getResultCode(), result.getData());
            } catch (RuntimeException e) {
                LinkForegroundService.endUse(fgsType);
                throw e;
            }

            LinkRemoteControlServer server = new LinkRemoteControlServer(
                getContext(),
                projection,
                pendingRemoteControlDeviceId,
                core.deviceManager
            );
            server.holdForegroundType(fgsType);
            // Installed before start() so the viewer's first signalling reply finds it.
            replaceServer(server);
            server.start();

            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed initializing remote control server", e);
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }

    // ===== Camera host: this phone's camera streamed to a paired PC (used as a webcam) =====
    // Unlike screen sharing there is no system consent dialog, so the per-device "camera"
    // permission is the gate. It is off until the user turns it on for that device (Full control
    // or the switch itself); the OS camera runtime prompt below still applies on top.
    // Set on the call pool, read again in the permission callback on the main thread.
    private volatile String pendingCameraDeviceId = null;
    private volatile boolean pendingCameraFront = false;

    @LinkMethod
    public void requestCameraHost(LinkCall call) {
        String deviceId = call.getString("deviceId");
        if (deviceId == null || !mayHost(deviceId, true)) {
            android.util.Log.i(TAG, "Blocked camera request from " + deviceId + " (permission off)");
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", "Camera access is off for this device");
            call.resolve(ret);
            return;
        }
        LinkRemoteControlServer running = current();
        if (running != null && running.isRunning()) {
            // As in requestRemoteControlHost: only the device already being streamed to resumes.
            boolean same = deviceId.equals(running.getTargetDeviceId());
            JSObject ret = new JSObject();
            ret.put("granted", same);
            if (!same) ret.put("error", "Already streaming to another device");
            call.resolve(ret);
            return;
        }
        // Set only once the request is allowed, so a refused one cannot retarget a pending start.
        pendingCameraDeviceId = deviceId;
        pendingCameraFront = "front".equals(call.getString("facing"));
        if (getPermissionState("camera") != app.tauri.PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call.invoke(), "onCameraPermissionResult");
            return;
        }
        startCameraHostNow(call);
    }

    // Called through LinkCore's @PermissionCallback of the same name.
    void onCameraPermissionResult(Invoke invoke) {
        LinkCall call = new LinkCall(invoke);
        if (getPermissionState("camera") != app.tauri.PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", "Camera permission denied");
            call.resolve(ret);
            return;
        }
        startCameraHostNow(call);
    }

    private void startCameraHostNow(LinkCall call) {
        try {
            replaceServer(null);
            LinkRemoteControlServer server = new LinkRemoteControlServer(getContext(), pendingCameraDeviceId, core.deviceManager, pendingCameraFront);
            // The camera type, for this stream only; the server drops it when the stream ends.
            LinkForegroundService.beginUse(LinkForegroundService.TYPE_CAMERA);
            server.holdForegroundType(LinkForegroundService.TYPE_CAMERA);
            // Installed before start() so the viewer's first signalling reply finds it.
            replaceServer(server);
            server.start();
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed starting camera host", e);
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }

    @LinkMethod
    public void stopRemoteControlHost(LinkCall call) {
        android.util.Log.i(TAG, "stopRemoteControlHost called");
        replaceServer(null);
        call.resolve();
    }
}
