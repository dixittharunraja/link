package in.rodix.link;

import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSObject;

// One feature area split out of LinkCore: its state, its @LinkMethod handlers (found by
// LinkCore's dispatcher on every feature as well as on the plugin itself) and the packet types it
// handles. The plugin owns the connection and the system hooks; a feature reaches them through
// `plugin`.
abstract class LinkFeature {
    // Every split-out class logs under the plugin's tag, as it did before the split.
    static final String TAG = "LinkCore";

    final LinkCore core;

    LinkFeature(LinkCore core) {
        this.core = core;
    }

    /** Adds this feature's packet handlers, keyed by exact packet type. */
    void registerPackets(java.util.Map<String, LinkCore.PacketHandler> handlers) {}

    /** Adds handlers for packet families addressed by type prefix (link.walkietalkie.*). */
    void registerPacketPrefixes(java.util.Map<String, LinkCore.PacketHandler> prefixHandlers) {}

    android.app.Activity getActivity() {
        return core.activity();
    }

    /** The application context. Use getActivity() only for what needs the screen (starting a
     *  settings page from it, a dialog). */
    android.content.Context getContext() {
        return core.appContext();
    }

    void notifyListeners(String event, JSObject data) {
        core.emit(event, data);
    }

    void broadcastToPermittedPeers(String permKey, LinkPacket packet) {
        core.broadcastToPermittedPeers(permKey, packet);
    }

    static boolean isEnabled(String name) {
        return LinkCore.isEnabled(name);
    }

    // Plugin's activity-result and permission helpers are protected in another package; these
    // route them through LinkCore, whose callback methods (found by name) then call back here.
    void startActivityForResult(Invoke invoke, android.content.Intent intent, String callbackName) {
        core.startActivityForResultFor(invoke, intent, callbackName);
    }

    void requestPermissionForAlias(String alias, Invoke invoke, String callbackName) {
        core.requestPermissionFor(alias, invoke, callbackName);
    }

    app.tauri.PermissionState getPermissionState(String alias) {
        return core.getPermissionState(alias);
    }
}
