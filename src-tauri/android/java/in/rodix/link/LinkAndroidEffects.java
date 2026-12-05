package in.rodix.link;

import in.rodix.link.util.LinkExecutors;

import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// The real LinkEffects: each act goes to the Android service or feature that performs it. The
// permission checks are not here; they are in the packet handlers, before these are called.
final class LinkAndroidEffects implements LinkEffects {
    private final LinkCore core;

    LinkAndroidEffects(LinkCore core) {
        this.core = core;
    }

    @Override
    public void emit(String event, JSObject data) {
        core.trigger(event, data != null ? data : new JSObject());
    }

    @Override
    public void send(String deviceId, LinkPacket packet) {
        LinkDeviceManager manager = core.deviceManager;
        if (manager != null) manager.sendTo(deviceId, packet);
    }

    @Override
    public void injectRemoteControl(JSONObject body) {
        core.remoteControl.injectInputNow(body);
    }

    @Override
    public void remoteInput(LinkPacket packet) {
        LinkRemoteInput.handleRemoteInput(core.appContext(), packet);
    }

    @Override
    public void pointer(JSONObject body) {
        LinkPointer.handle(core.appContext(), body);
    }

    @Override
    public void digitizer(int x, int y, boolean touching) {
        core.inputRelay.injectDigitizerEvent(x, y, touching);
    }

    @Override
    public void sendAppList(String deviceId) {
        // Reading every icon takes a moment; keep it off the network thread.
        LinkExecutors.run(() -> send(deviceId, LinkApps.buildListPacket(core.appContext())));
    }

    @Override
    public void launchApp(String packageName) {
        LinkApps.launch(core.appContext(), packageName);
    }

    @Override
    public void telephony(String action) {
        if ("mute".equalsIgnoreCase(action)) {
            LinkTelephony.silenceRinger(core.appContext());
        } else if ("reject".equalsIgnoreCase(action) || "decline".equalsIgnoreCase(action)) {
            LinkTelephony.endCall(core.appContext());
        } else if ("accept".equalsIgnoreCase(action)) {
            LinkTelephony.acceptCall(core.appContext());
        }
    }

    @Override
    public void replyToNotification(String replyId, String message) {
        core.telephony.replyToNotificationNow(replyId, message);
    }

    @Override
    public void locate(String deviceId) {
        LinkLocation.locate(core.appContext(), reply -> send(deviceId, reply));
    }
}
