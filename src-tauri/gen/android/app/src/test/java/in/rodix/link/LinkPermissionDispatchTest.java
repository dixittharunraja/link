package in.rodix.link;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import app.tauri.plugin.JSObject;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

/**
 * Drives the real packet handler map (LinkCore.dispatchPacket) with each gated feature's packets,
 * once with that device's switch off and once with it on, and records what reaches LinkEffects (the
 * accessibility injection, telephony, notification replies, location, the file server, the prompts on
 * screen). Off: nothing may arrive. On: the act must arrive. The permission file is held in memory.
 */
public class LinkPermissionDispatchTest {
    private static final String DEVICE = "device-under-test";

    /** Records every act, by name. */
    private static final class Recorder implements LinkEffects {
        final List<String> acts = new ArrayList<>();
        final List<LinkPacket> sent = new ArrayList<>();

        @Override public void emit(String event, JSObject data) { acts.add("emit:" + event); }
        @Override public void send(String deviceId, LinkPacket packet) { sent.add(packet); acts.add("send:" + packet.type); }
        @Override public void injectRemoteControl(JSONObject body) { acts.add("injectRemoteControl"); }
        @Override public void remoteInput(LinkPacket packet) { acts.add("remoteInput"); }
        @Override public void pointer(JSONObject body) { acts.add("pointer"); }
        @Override public void digitizer(int x, int y, boolean touching) { acts.add("digitizer"); }
        @Override public void sendAppList(String deviceId) { acts.add("sendAppList"); }
        @Override public void launchApp(String packageName) { acts.add("launchApp"); }
        @Override public void telephony(String action) { acts.add("telephony:" + action); }
        @Override public void replyToNotification(String replyId, String message) { acts.add("replyToNotification"); }
        @Override public void locate(String deviceId) { acts.add("locate"); }
    }

    private LinkCore core;
    private Recorder effects;

    @Before
    public void setUp() {
        // With the framework stubbed (unitTests.isReturnDefaultValues), a plugin and all its features
        // can be built; nothing Android-backed runs because every act goes to the recorder.
        core = new LinkCore(new android.app.Activity());
        effects = new Recorder();
        core.effects = effects;
    }

    @After
    public void tearDown() {
        LinkRemoteControl.replaceServer(null);
        LinkDevicePermissions.useMemoryStorageForTests(null);
    }

    /** Stores every permission key for DEVICE as on, except `off`. */
    private static void permissions(String off) throws Exception {
        JSONObject device = new JSONObject();
        for (String key : LinkCapabilitiesSchema.ALL_PERMISSION_KEYS) device.put(key, !key.equals(off));
        LinkDevicePermissions.useMemoryStorageForTests(new JSONObject().put(DEVICE, device).toString());
    }

    private static void allOn() throws Exception {
        permissions("");
    }

    private void dispatch(String type, JSONObject body) {
        core.dispatchPacket(DEVICE, new LinkPacket(type, body));
    }

    private static JSONObject body(Object... kv) throws Exception {
        JSONObject o = new JSONObject();
        for (int i = 0; i < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
        return o;
    }

    // ---- remoteinput: app list and launch, pointer, typed input, pen ----

    private void sendRemoteInputPackets() throws Exception {
        dispatch(LinkApps.PACKET_REQUEST, new JSONObject());
        dispatch(LinkApps.PACKET_LAUNCH, body("package", "com.example"));
        dispatch(LinkPointer.PACKET_TYPE_POINTER, body("dx", 1, "dy", 1));
        dispatch(LinkRemoteInput.PACKET_TYPE_REMOTEINPUT_SEND, body("text", "hello"));
        dispatch("link.digitizer", body("x", 10, "y", 10, "touching", true));
    }

    @Test
    public void remoteInputOffReachesNothing() throws Exception {
        permissions("remoteinput");
        sendRemoteInputPackets();
        assertTrue(effects.acts.toString(), effects.acts.isEmpty());
    }

    @Test
    public void remoteInputOnReachesEachEffect() throws Exception {
        allOn();
        sendRemoteInputPackets();
        assertTrue(effects.acts.contains("sendAppList"));
        assertTrue(effects.acts.contains("launchApp"));
        assertTrue(effects.acts.contains("pointer"));
        assertTrue(effects.acts.contains("remoteInput"));
        assertTrue(effects.acts.contains("digitizer"));
    }

    // ---- remotecontrol: the request prompt, and injected input ----

    @Test
    public void remoteControlOffRaisesNoPromptAndInjectsNothing() throws Exception {
        permissions("remotecontrol");
        LinkRemoteControl.replaceServer(LinkRemoteControlServer.runningForTests(DEVICE, false));
        dispatch("link.remotecontrol.input", body("action", "tap", "x", 0.5, "y", 0.5));
        LinkRemoteControl.replaceServer(null);
        dispatch("link.remotecontrol.signal", body("type", "request"));
        assertFalse(effects.acts.toString(), effects.acts.contains("emit:remoteControlSignalReceived"));
        assertFalse(effects.acts.contains("injectRemoteControl"));
    }

    @Test
    public void remoteControlOnPromptsAndInjectsOnlyIntoTheRunningSession() throws Exception {
        allOn();
        dispatch("link.remotecontrol.signal", body("type", "request"));
        assertTrue(effects.acts.contains("emit:remoteControlSignalReceived"));

        // No session: switch on is not enough.
        dispatch("link.remotecontrol.input", body("action", "tap", "x", 0.5, "y", 0.5));
        assertFalse(effects.acts.contains("injectRemoteControl"));

        // A session with another viewer: still refused.
        LinkRemoteControl.replaceServer(LinkRemoteControlServer.runningForTests("someone-else", false));
        dispatch("link.remotecontrol.input", body("action", "tap", "x", 0.5, "y", 0.5));
        assertFalse(effects.acts.contains("injectRemoteControl"));

        // A camera stream has no screen to steer.
        LinkRemoteControl.replaceServer(LinkRemoteControlServer.runningForTests(DEVICE, true));
        dispatch("link.remotecontrol.input", body("action", "tap", "x", 0.5, "y", 0.5));
        assertFalse(effects.acts.contains("injectRemoteControl"));

        // This device's own screen session: injected.
        LinkRemoteControl.replaceServer(LinkRemoteControlServer.runningForTests(DEVICE, false));
        dispatch("link.remotecontrol.input", body("action", "tap", "x", 0.5, "y", 0.5));
        assertTrue(effects.acts.contains("injectRemoteControl"));
    }

    // ---- camera: the camera request prompt ----

    @Test
    public void cameraOffRaisesNoPrompt() throws Exception {
        permissions("camera");
        dispatch("link.remotecontrol.signal", body("type", "request", "source", "camera"));
        assertFalse(effects.acts.toString(), effects.acts.contains("emit:remoteControlSignalReceived"));
    }

    @Test
    public void cameraOnPrompts() throws Exception {
        allOn();
        dispatch("link.remotecontrol.signal", body("type", "request", "source", "camera"));
        assertTrue(effects.acts.contains("emit:remoteControlSignalReceived"));
    }

    @Test
    public void cameraSwitchDoesNotGateScreenAndViceVersa() throws Exception {
        permissions("camera");
        dispatch("link.remotecontrol.signal", body("type", "request"));
        assertTrue(effects.acts.contains("emit:remoteControlSignalReceived"));
    }

    // ---- telephony: answer, decline, mute ----

    @Test
    public void telephonyOffDoesNothing() throws Exception {
        permissions("telephony");
        for (String action : new String[]{"accept", "reject", "mute"}) {
            dispatch(LinkTelephony.PACKET_TYPE_TELEPHONY_REQUEST, body("action", action));
        }
        assertTrue(effects.acts.toString(), effects.acts.isEmpty());
    }

    @Test
    public void telephonyOnActs() throws Exception {
        allOn();
        dispatch(LinkTelephony.PACKET_TYPE_TELEPHONY_REQUEST, body("action", "accept"));
        dispatch(LinkTelephony.PACKET_TYPE_TELEPHONY_REQUEST, body("action", "reject"));
        assertTrue(effects.acts.contains("telephony:accept"));
        assertTrue(effects.acts.contains("telephony:reject"));
    }

    // ---- notification: replies ----

    @Test
    public void notificationOffSendsNoReply() throws Exception {
        permissions("notification");
        dispatch("link.notification.reply", body("requestReplyId", "r1", "message", "hi"));
        assertTrue(effects.acts.toString(), effects.acts.isEmpty());
    }

    @Test
    public void notificationOnReplies() throws Exception {
        allOn();
        dispatch("link.notification.reply", body("requestReplyId", "r1", "message", "hi"));
        assertTrue(effects.acts.contains("replyToNotification"));
    }

    // ---- location ----

    @Test
    public void locationOffTakesNoFixAndSaysSo() throws Exception {
        permissions("location");
        dispatch(LinkLocation.PACKET_TYPE_REQUEST, new JSONObject());
        assertFalse(effects.acts.contains("locate"));
        assertEquals(1, effects.sent.size());
        assertEquals("notAllowed", effects.sent.get(0).body.optString("status"));
    }

    @Test
    public void locationOnTakesAFix() throws Exception {
        allOn();
        dispatch(LinkLocation.PACKET_TYPE_REQUEST, new JSONObject());
        assertTrue(effects.acts.contains("locate"));
    }

    // ---- fileaccess: where the file server listens ----

    @Test
    public void fileAccessOffRefusesTheFileServer() throws Exception {
        permissions("fileaccess");
        dispatch("link.fs.request", body("action", "open", "requestId", "q1"));
        assertEquals(1, effects.sent.size());
        JSONObject reply = effects.sent.get(0).body;
        assertFalse(reply.optBoolean("success"));
        assertEquals("Permission denied", reply.optString("error"));
    }

    @Test
    public void fileAccessOnGetsPastThePermission() throws Exception {
        allOn();
        dispatch("link.fs.request", body("action", "open", "requestId", "q1"));
        assertEquals(1, effects.sent.size());
        // No file server runs in this test, so the answer is that, not a refusal.
        assertEquals("The file server is not running", effects.sent.get(0).body.optString("error"));
    }

    // ---- every gated key: an unpaired or unknown sender gets nothing ----

    @Test
    public void unknownSenderGetsNothing() throws Exception {
        allOn();
        LinkPacket request = new LinkPacket(LinkTelephony.PACKET_TYPE_TELEPHONY_REQUEST, body("action", "accept"));
        core.dispatchPacket("someone-not-paired", request);
        core.dispatchPacket("someone-not-paired", new LinkPacket(LinkApps.PACKET_LAUNCH, body("package", "x")));
        assertTrue(effects.acts.toString(), effects.acts.isEmpty());
    }
}
