package in.rodix.link;

import app.tauri.plugin.JSObject;

import org.json.JSONObject;

// Everything a paired device's packet can make this phone do, behind one interface. Packet handlers
// check the sender's per-device switch and then act only through here, so a local test can replace
// it (LinkCore.effects) and drive the real handler map: with a switch off nothing must arrive here,
// with it on the act must. LinkAndroidEffects is the real implementation.
interface LinkEffects {
    /** Something for the screen: a prompt (remote control, camera), a pointer position, a status. */
    void emit(String event, JSObject data);

    /** A packet back to a device (a location fix or status, where the file server listens). */
    void send(String deviceId, LinkPacket packet);

    /** A remote-control tap, swipe, text or key, injected through the accessibility service. */
    void injectRemoteControl(JSONObject body);

    /** Remote input (text or a key into the focused field). */
    void remoteInput(LinkPacket packet);

    /** A pointer (mouse) packet from remote input. */
    void pointer(JSONObject body);

    /** A pen/digitizer touch, or the end of one (touching false). */
    void digitizer(int x, int y, boolean touching);

    /** The list of this device's launchable apps, sent to deviceId. */
    void sendAppList(String deviceId);

    /** Launches one of this device's apps. */
    void launchApp(String packageName);

    /** Answer, decline or mute the ringing call ("accept", "reject", "mute"). */
    void telephony(String action);

    /** Replies to a mirrored notification that offered a reply action. */
    void replyToNotification(String replyId, String message);

    /** Takes a location fix and sends it (and its status packets) to deviceId. */
    void locate(String deviceId);
}
