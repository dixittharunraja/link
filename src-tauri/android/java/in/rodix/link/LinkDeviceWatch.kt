package `in`.rodix.link

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BitmapFactory
import android.graphics.Bitmap
import android.hardware.camera2.CameraManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.net.Uri
import android.os.BatteryManager
import android.os.Handler
import android.os.HandlerThread
import android.provider.ContactsContract
import android.service.notification.NotificationListenerService
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import uniffi.app_lib.CallEvent
import uniffi.app_lib.DeviceWatch
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * What LinkDevice reports to the core while it watches (a paired device is connected): every receiver, listener
 * and callback here exists only between start() and stop(), so an idle phone pays nothing. Callbacks run on one
 * thread of their own, which also keeps contact lookups and the torch registration (it can block for a second)
 * off the main thread. Each report only queues in the core, which reads the state and decides what to send.
 */
internal class LinkDeviceWatch(context: Context, private val device: LinkDevice, private val news: DeviceWatch) {
    private val app = context.applicationContext
    private val thread = HandlerThread("link-device-watch").apply { start() }
    private val handler = Handler(thread.looper)
    private val receivers = mutableListOf<BroadcastReceiver>()
    @Volatile
    private var stopped = false

    /** Watches everything, or nothing: one that throws partway takes back what it registered, then rethrows. */
    fun start() {
        try {
            watchAll()
        } catch (t: Throwable) {
            stop()
            throw t
        }
    }

    private fun watchAll() {
        watchBattery()
        watchClipboard()
        watchLock()
        watchVolume()
        handler.post { watchMedia() }
        LinkPhoneNotifications.onListenerConnected = { handler.post { watchMedia() } }
        rebindNotificationListener()
        handler.post { watchTorch() }
        watchDnd()
        watchCalls()
    }

    fun stop() {
        stopped = true
        LinkPhoneNotifications.onListenerConnected = null
        for (r in receivers) quietly { app.unregisterReceiver(r) }
        receivers.clear()
        clipListener?.let { l -> quietly { app.getSystemService(ClipboardManager::class.java)?.removePrimaryClipChangedListener(l) } }
        clipListener = null
        handler.post {
            unwatchMedia()
            torchCallback?.let { cb -> quietly { app.getSystemService(CameraManager::class.java)?.unregisterTorchCallback(cb) } }
            torchCallback = null
            thread.quitSafely()
        }
    }

    /** System broadcasts are registered not exported: the system still delivers its own, and no other app can
     *  spoof them. [flags] overrides that where the broadcast needs it. */
    private fun register(filter: IntentFilter, flags: Int = ContextCompat.RECEIVER_NOT_EXPORTED, onReceive: (Intent) -> Unit) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (!stopped) quietly { onReceive(intent) }
            }
        }
        ContextCompat.registerReceiver(app, receiver, filter, null, handler, flags)
        receivers.add(receiver)
    }

    // ---- Battery: only a change in charge or charging, or the system's low/okay warning ----

    private var lastBattery: Pair<Boolean, Int>? = null

    private fun watchBattery() {
        // A TV has no battery to report (LinkDevice.battery).
        if (LinkIdentity.isTv(app)) return
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_BATTERY_CHANGED)
            addAction(Intent.ACTION_BATTERY_LOW)
            addAction(Intent.ACTION_BATTERY_OKAY)
        }
        register(filter) { intent ->
            if (intent.action != Intent.ACTION_BATTERY_CHANGED) return@register news.battery()
            // This broadcast also fires for temperature and voltage, which nobody is told about.
            val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100).coerceAtLeast(1)
            val now = (intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0) to intent.getIntExtra(BatteryManager.EXTRA_LEVEL, 100) * 100 / scale
            if (now != lastBattery) {
                lastBattery = now
                news.battery()
            }
        }
    }

    // ---- Clipboard: every copied text; the core ignores what it wrote itself ----

    private var clipListener: ClipboardManager.OnPrimaryClipChangedListener? = null

    private fun watchClipboard() {
        val cm = app.getSystemService(ClipboardManager::class.java) ?: return
        val listener = ClipboardManager.OnPrimaryClipChangedListener {
            if (stopped) return@OnPrimaryClipChangedListener
            quietly {
                val item = cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0) ?: return@quietly
                // Copied files are not synced.
                if (item.uri != null) return@quietly
                val text = item.text?.toString()
                if (!text.isNullOrEmpty()) news.clipboard(text)
            }
        }
        cm.addPrimaryClipChangedListener(listener)
        clipListener = listener
    }

    // ---- Lock: every lock and unlock, including the system's timeout ----

    private fun watchLock() {
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        register(filter) { news.locked(app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked ?: false) }
    }

    // ---- Volume: the broadcast fires for every stream on each step of a key or slider, so one report per 250 ms ----

    private val volumePending = AtomicBoolean(false)

    private fun watchVolume() {
        register(IntentFilter(VOLUME_CHANGED)) {
            if (volumePending.compareAndSet(false, true)) {
                handler.postDelayed({
                    volumePending.set(false)
                    if (!stopped) news.volume()
                }, VOLUME_COALESCE_MS)
            }
        }
    }

    // ---- Media: players coming and going, and their changes. A track change reports metadata and playback
    // state separately, so changes settle for 300 ms into one report. ----

    private var sessionsListener: MediaSessionManager.OnActiveSessionsChangedListener? = null
    private val controllerCallbacks = mutableListOf<Pair<MediaController, MediaController.Callback>>()
    private val mediaChanged = Runnable { if (!stopped) news.media() }

    private fun mediaSoon() {
        handler.removeCallbacks(mediaChanged)
        handler.postDelayed(mediaChanged, MEDIA_SETTLE_MS)
    }

    /** On the watch thread. Needs notification access, so it is tried again when the listener binds. */
    private fun watchMedia() {
        if (stopped || sessionsListener != null || !LinkNotificationReceiver.isPermissionGranted(app)) return
        quietly {
            val manager = app.getSystemService(MediaSessionManager::class.java) ?: return@quietly
            val component = ComponentName(app, LinkNotificationReceiver::class.java)
            val listener = MediaSessionManager.OnActiveSessionsChangedListener { controllers ->
                trackControllers(controllers)
                mediaSoon()
            }
            manager.addOnActiveSessionsChangedListener(listener, component, handler)
            sessionsListener = listener
            trackControllers(manager.getActiveSessions(component))
            mediaSoon()
        }
    }

    private fun unwatchMedia() {
        sessionsListener?.let { l -> quietly { app.getSystemService(MediaSessionManager::class.java)?.removeOnActiveSessionsChangedListener(l) } }
        sessionsListener = null
        trackControllers(null)
        handler.removeCallbacks(mediaChanged)
    }

    private fun trackControllers(controllers: List<MediaController>?) {
        for ((controller, callback) in controllerCallbacks) quietly { controller.unregisterCallback(callback) }
        controllerCallbacks.clear()
        for (controller in controllers ?: return) {
            val callback = object : MediaController.Callback() {
                // Players republish their state to move the position along; only a change in play state or
                // in the controls offered is worth a report.
                private var lastState = -1
                private var lastActions = -1L

                override fun onPlaybackStateChanged(state: PlaybackState?) {
                    val code = state?.state ?: -1
                    val actions = state?.actions ?: -1L
                    if (code == lastState && actions == lastActions) return
                    lastState = code
                    lastActions = actions
                    mediaSoon()
                }

                override fun onMetadataChanged(metadata: MediaMetadata?) = mediaSoon()

                override fun onSessionDestroyed() = mediaSoon()
            }
            try {
                controller.registerCallback(callback, handler)
                controllerCallbacks.add(controller to callback)
            } catch (e: Exception) {
                // That player's changes then show only when the players change.
                android.util.Log.w(TAG, "Could not watch a media session", e)
            }
        }
    }

    /** After an app update the listener can show as allowed in Settings without being bound, so no notification
     *  arrives; this reconnects it, and does nothing if it is bound. */
    private fun rebindNotificationListener() {
        if (LinkNotificationReceiver.instance != null || !LinkNotificationReceiver.isPermissionGranted(app)) return
        quietly { NotificationListenerService.requestRebind(ComponentName(app, LinkNotificationReceiver::class.java)) }
    }

    // ---- Torch: changes made outside Link (quick settings, other apps); not each blink while ringing ----

    private var torchCallback: CameraManager.TorchCallback? = null

    /** On the watch thread: registering queries the camera hardware and can block for over a second. */
    private fun watchTorch() {
        if (stopped || LinkIdentity.isTv(app)) return
        quietly {
            val cm = app.getSystemService(CameraManager::class.java) ?: return@quietly
            val callback = object : CameraManager.TorchCallback() {
                override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
                    device.torchState = enabled
                    // Peers hear only the final state, once ringing stops.
                    if (!stopped && !device.ringing) news.torch(enabled)
                }
            }
            cm.registerTorchCallback(callback, handler)
            torchCallback = callback
        }
    }

    // ---- Do Not Disturb ----

    private fun watchDnd() {
        register(IntentFilter(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED)) {
            // The broadcast fires even without Do Not Disturb access, which reading the state needs.
            if (app.getSystemService(NotificationManager::class.java)?.isNotificationPolicyAccessGranted == true) news.dnd()
        }
    }

    // ---- Calls: each phone-state broadcast as it comes (the core runs the call's states), with the caller's
    // name and photo from the address book ----

    // Name and photo per number for the call in progress: one call reports ringing and talking for the same
    // number. Cleared when the call ends, so contact edits show on the next call.
    private val contacts = HashMap<String, Pair<String?, ByteArray?>>()

    private fun watchCalls() {
        if (LinkIdentity.isTv(app)) return
        // Exported, as the phone has always registered it: the phone-state broadcast comes from the telephony
        // process, and a call must never go unreported because a version filtered it.
        register(IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED), ContextCompat.RECEIVER_EXPORTED) { intent ->
            @Suppress("DEPRECATION")
            val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)
            val event = when (intent.getStringExtra(TelephonyManager.EXTRA_STATE)) {
                TelephonyManager.EXTRA_STATE_RINGING -> CallEvent.RINGING
                TelephonyManager.EXTRA_STATE_OFFHOOK -> CallEvent.TALKING
                TelephonyManager.EXTRA_STATE_IDLE -> CallEvent.ENDED
                else -> return@register
            }
            // Answered or over: a ringer a peer muted rings again for the next call.
            if (event != CallEvent.RINGING) device.restoreRinger()
            val (name, photo) = contact(number)
            news.call(event, number, name, photo)
            if (event == CallEvent.ENDED) contacts.clear()
        }
    }

    private fun contact(number: String?): Pair<String?, ByteArray?> {
        if (number.isNullOrEmpty()) return null to null
        return contacts.getOrPut(number) { lookupContact(number) }
    }

    /** The contact's name and photo (a 96 px PNG) for [number], either null when there is none. */
    private fun lookupContact(number: String): Pair<String?, ByteArray?> {
        return try {
            val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
            val projection = arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME, ContactsContract.PhoneLookup.PHOTO_URI)
            app.contentResolver.query(uri, projection, null, null, null)?.use { c ->
                if (!c.moveToFirst()) return@use null to null
                val name = c.getColumnIndex(ContactsContract.PhoneLookup.DISPLAY_NAME).takeIf { it >= 0 }?.let { c.getString(it) }
                val photo = c.getColumnIndex(ContactsContract.PhoneLookup.PHOTO_URI).takeIf { it >= 0 }?.let { c.getString(it) }?.let { photoPng(Uri.parse(it)) }
                name to photo
            } ?: (null to null)
        } catch (e: Exception) {
            // No contacts permission, or no such contact: the peer shows the number.
            null to null
        }
    }

    private fun photoPng(uri: Uri): ByteArray? = try {
        app.contentResolver.openInputStream(uri)?.use { input ->
            val bitmap = BitmapFactory.decodeStream(input) ?: return@use null
            val small = Bitmap.createScaledBitmap(bitmap, CONTACT_PHOTO_PX, CONTACT_PHOTO_PX, true)
            ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.PNG, 90, it) }.toByteArray()
        }
    } catch (e: Exception) {
        null
    }

    private inline fun quietly(call: () -> Unit) {
        try {
            call()
        } catch (e: Exception) {
            android.util.Log.w(TAG, "A device watch step failed", e)
        }
    }

    companion object {
        private const val TAG = "LinkDeviceWatch"
        private const val VOLUME_CHANGED = "android.media.VOLUME_CHANGED_ACTION"
        private const val VOLUME_COALESCE_MS = 250L
        private const val MEDIA_SETTLE_MS = 300L
        private const val CONTACT_PHOTO_PX = 96
    }
}
