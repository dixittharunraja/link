package `in`.rodix.link

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

/**
 * What the app does once per process besides the Rust core: keep the foreground service up, post the "Link is
 * active" notification, and keep the Share sheet's device shortcuts in step with who is connected. Called by
 * LinkForegroundService and by LinkPlugin.load, whichever comes first.
 */
object LinkProcess {
    private const val TAG = "LinkProcess"

    @Volatile private var started = false

    /** The connections as the share shortcuts and the Share screen read them. */
    @Volatile
    @JvmStatic
    var deviceManager: LinkDeviceManager? = null
        private set

    @JvmStatic
    @Synchronized
    fun ensureStarted(context: Context) {
        if (started) return
        val app = context.applicationContext
        try {
            // Keeps the process and its sockets alive without a screen. When the service itself is starting,
            // asking again from the background could be refused.
            if (!LinkForegroundService.isRunning()) {
                try {
                    ContextCompat.startForegroundService(app, Intent(app, LinkForegroundService::class.java))
                } catch (e: Exception) {
                    android.util.Log.e(TAG, "Could not start the foreground service", e)
                }
            }
            val manager = LinkDeviceManager()
            deviceManager = manager
            // Devices connecting and leaving, for the share shortcuts.
            LinkRustCore.setPeerWatch(LinkPeerWatch(app))
            LinkActiveNotification.show(app)
            // Asks the core for the paired devices, which blocks: not on the main thread (the service's onCreate).
            `in`.rodix.link.util.LinkExecutors.run { LinkShareShortcuts.refreshShortcuts(app, manager) }
            // Only once it all worked: a failure here is tried again by the next caller (the activity, the service).
            started = true
        } catch (e: Exception) {
            android.util.Log.e(TAG, "Could not start", e)
        }
    }

    /** A device connected or left: a paired one gets its share shortcut, kept or dropped. */
    fun onPeer(context: Context, deviceId: String, connected: Boolean) {
        val manager = deviceManager ?: return
        if (connected) {
            if (!manager.hasTrustedPeer(deviceId)) return
            LinkShareShortcuts.rememberDeviceType(context, deviceId, manager.deviceTypeOf(deviceId))
        }
        LinkShareShortcuts.refreshShortcutsIfChanged(context, manager)
    }
}
