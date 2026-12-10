package `in`.rodix.link

import android.content.Context
import android.os.Build
import java.io.File

/**
 * The one place that starts the Rust core (one per process; a second call finds it running). The foreground
 * service, the boot receiver and the activity all come through here, so they always pass the same folders: the
 * core's state in files/core, received files in Link/Downloads. The activity calls it before Tauri starts, so
 * Tauri runs on the core's runtime (lib.rs, adopt_core_runtime).
 */
object LinkRustCore {
    /** The optional screens a phone has (the UI's LinkFeature names): the capability report. */
    private val UI_FEATURES = listOf(
        "locationAccess", "deviceApps", "sharedFiles", "immersiveMode", "mouseRelay", "joystickController",
        "remoteMicHost", "remoteMicListen", "remoteControlHost", "vibrate",
    )

    private const val TAG = "LinkCore"

    @JvmStatic
    fun start(context: Context) {
        val app = context.applicationContext
        try {
            val type = if (LinkIdentity.isTv(app)) "tv" else "phone"
            uniffi.app_lib.startCore(
                File(app.filesDir, "core").path,
                LinkStorage.saveDir().path,
                File(app.cacheDir, "core").path,
                uniffi.app_lib.DeviceProfile(Build.MODEL ?: "", type),
                KeystoreKeyProtection(KeystoreKeyProtection::keystoreKey),
                LinkNetwork(app),
                LinkStorage(app),
                LinkShell(app),
                LinkControls(app),
                LinkAudio(app),
                LinkVideo(app),
                LinkDevice(app),
                UI_FEATURES,
            )
        } catch (t: Throwable) {
            // A library that fails to load is an Error, not an Exception: it must not take the caller down.
            android.util.Log.e(TAG, "Could not start Link's Rust core", t)
        }
    }

    /** The core's network: listeners, discovery and connections. Only the foreground service calls this, so the
     *  network runs while the service keeps the process alive. Once per process. */
    @JvmStatic
    fun startServices(context: Context) {
        try {
            uniffi.app_lib.startServices()
            LinkNetwork.watch(context)
        } catch (t: Throwable) {
            android.util.Log.e(TAG, "Could not start the Rust core's network", t)
        }
    }

    /** The app came to the front: the core hears broadcasts for a while, announces and redials. */
    @JvmStatic
    fun appInUse() {
        try {
            uniffi.app_lib.appInUse()
        } catch (t: Throwable) {
            android.util.Log.e(TAG, "Could not tell the core the app is in use", t)
        }
    }

    /** "Start with the phone" is on and a device is paired; false if the core could not start. */
    @JvmStatic
    fun startsAtBoot(): Boolean = try {
        uniffi.app_lib.startsAtBoot()
    } catch (t: Throwable) {
        android.util.Log.e(TAG, "Could not ask the Rust core about starting at boot", t)
        false
    }

    // ---- What the phone's remaining Java features ask of the core. Each answers safely when the core is not
    // running (nothing connected, nothing allowed), and never throws into the caller. ----

    private inline fun <T> ask(what: String, fallback: T, call: () -> T): T = try {
        call()
    } catch (t: Throwable) {
        android.util.Log.e(TAG, "Could not $what", t)
        fallback
    }

    /** An event for the page (system bars, files shared in, the app resumed), sent like every core event. */
    @JvmStatic
    fun emitUiEvent(name: String, body: org.json.JSONObject) {
        ask("tell the page $name", Unit) { uniffi.app_lib.emitUiEvent(name, body.toString()) }
    }

    @JvmStatic
    fun connectedDevices(): List<uniffi.app_lib.ConnectedPeer> =
        ask("list connected devices", emptyList()) { uniffi.app_lib.connectedDevices() }

    @JvmStatic
    fun trustedDevices(): List<uniffi.app_lib.PairedDevice> =
        ask("list paired devices", emptyList()) { uniffi.app_lib.trustedDevices() }

    @JvmStatic
    fun markSession(deviceId: String, seconds: Int) {
        ask("mark a session", Unit) { uniffi.app_lib.markSession(deviceId, seconds.toUInt()) }
    }

    /** Offers shared files to a paired device; null when offered, else why not (for a toast). The core opens
     *  the files before this returns. Blocks: never call it on the main thread. */
    @JvmStatic
    fun sendFiles(deviceId: String, sources: List<String>): String? = try {
        uniffi.app_lib.sendFiles(deviceId, sources)
        null
    } catch (e: uniffi.app_lib.FfiException.Failed) {
        e.reason
    } catch (t: Throwable) {
        android.util.Log.e(TAG, "Could not send files", t)
        "Couldn't send the files"
    }

    @JvmStatic
    fun setPeerWatch(host: uniffi.app_lib.PeerWatch) {
        ask("watch devices come and go", Unit) { uniffi.app_lib.setPeerWatch(host) }
    }
}
