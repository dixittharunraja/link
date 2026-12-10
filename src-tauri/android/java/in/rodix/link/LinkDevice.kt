package `in`.rodix.link

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.MediaPlayer
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.BatteryManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.telecom.TelecomManager
import android.view.KeyEvent
import org.json.JSONObject
import uniffi.app_lib.Battery
import uniffi.app_lib.Device
import uniffi.app_lib.DeviceWatch
import uniffi.app_lib.DndState
import uniffi.app_lib.Located
import uniffi.app_lib.PhoneApp
import uniffi.app_lib.Session
import uniffi.app_lib.Sink
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The phone's own features for the Rust core (core/platform, `Device`): clipboard, battery, lock, stream volumes,
 * media sessions, ringing to be found, location, torch, Do Not Disturb, notification replies, calls and apps.
 * The core decides who may ask and builds every packet; this only reads and drives the phone. Every call catches
 * its own failures and answers "cannot", so nothing is thrown into the core.
 */
class LinkDevice(context: Context) : Device {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private var watcher: LinkDeviceWatch? = null

    override fun watch(on: Boolean, news: DeviceWatch) {
        synchronized(lock) {
            if (on) {
                if (watcher != null) return
                watcher = safe("start watching", null) { LinkDeviceWatch(app, this, news).also { it.start() } }
                LinkPhoneNotifications.news = news
            } else {
                LinkPhoneNotifications.news = null
                watcher?.let { safe("stop watching", Unit) { it.stop() } }
                watcher = null
            }
        }
    }

    override fun features(): List<String> =
        LinkDeviceMath.featureKeys(isTv, app.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY))

    private val isTv: Boolean by lazy { LinkIdentity.isTv(app) }

    // ---- Clipboard ----

    override fun clipboard(): String? = safe("read the clipboard", null) {
        // Null from Android 10 on unless Link has focus: the system keeps the clipboard from background apps.
        app.getSystemService(ClipboardManager::class.java)?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
    }

    override fun setClipboard(text: String) {
        safe("write the clipboard", Unit) { app.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("link", text)) }
    }

    // ---- Battery and lock ----

    override fun battery(): Battery? = safe("read the battery", null) {
        // A TV runs on mains power: peers would show a meaningless 100%.
        if (isTv) return@safe null
        val intent = app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return@safe null
        if (!intent.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true)) return@safe null
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, 100)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100).coerceAtLeast(1)
        Battery(intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0, (level * 100 / scale).coerceIn(0, 100).toUInt())
    }

    override fun locked(): Boolean? = safe("read the lock state", null) { app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked }

    // Through the accessibility service (a global lock action): no device-admin rights to get stuck with.
    override fun lock(): Boolean = safe("lock the screen", false) { LinkAccessibilityService.getInstance()?.lockScreen() ?: false }

    // ---- Volume ----

    private val audio: AudioManager? get() = app.getSystemService(AudioManager::class.java)

    override fun volumeSinks(): List<Sink> = safe("read the volumes", emptyList()) {
        val am = audio ?: return@safe emptyList()
        SINKS.map { (id, name, stream) ->
            Sink(id, name, LinkDeviceMath.indexToPercent(am.getStreamVolume(stream), am.getStreamMaxVolume(stream)).toUInt(), am.isStreamMute(stream))
        }
    }

    override fun setVolume(sink: String, percent: UInt) {
        safe("set a volume", Unit) {
            val am = audio ?: return@safe
            val stream = stream(sink) ?: return@safe
            am.setStreamVolume(stream, LinkDeviceMath.percentToIndex(percent.toInt(), am.getStreamMaxVolume(stream)), 0)
        }
    }

    override fun setMuted(sink: String, muted: Boolean) {
        safe("mute a volume", Unit) {
            val am = audio ?: return@safe
            val stream = stream(sink) ?: return@safe
            if (stream == AudioManager.STREAM_NOTIFICATION || stream == AudioManager.STREAM_RING) {
                // The ringer mode too, so the status bar shows the phone as muted.
                setRingerMode(am, if (muted) LinkDeviceMath.ringerModeForMute(Build.MANUFACTURER ?: "") else AudioManager.RINGER_MODE_NORMAL)
            }
            try {
                am.adjustStreamVolume(stream, if (muted) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE, 0)
            } catch (e: Exception) {
                // Some streams refuse mute on some devices; the volume stays as it was.
            }
        }
    }

    private fun setRingerMode(am: AudioManager, mode: Int) {
        try {
            am.setRingerMode(mode)
        } catch (e: SecurityException) {
            // Silent mode needs Do Not Disturb access on some versions; vibrate does not.
            if (mode == AudioManager.RINGER_MODE_SILENT) {
                try {
                    am.setRingerMode(AudioManager.RINGER_MODE_VIBRATE)
                } catch (e2: Exception) {
                    android.util.Log.w(TAG, "Could not set the ringer mode", e2)
                }
            }
        }
    }

    private fun stream(sink: String): Int? = when (sink) {
        "media" -> AudioManager.STREAM_MUSIC
        "notification" -> AudioManager.STREAM_NOTIFICATION
        "ring" -> AudioManager.STREAM_RING
        "alarm" -> AudioManager.STREAM_ALARM
        "system" -> AudioManager.STREAM_SYSTEM
        else -> null
    }

    // ---- Media ----

    /** The players' controllers; empty without notification access, which reading them needs. */
    internal fun controllers(): List<MediaController> {
        if (!LinkNotificationReceiver.isPermissionGranted(app)) return emptyList()
        val manager = app.getSystemService(MediaSessionManager::class.java) ?: return emptyList()
        return manager.getActiveSessions(ComponentName(app, LinkNotificationReceiver::class.java)) ?: emptyList()
    }

    override fun mediaSessions(): List<Session> = safe("read the media sessions", emptyList()) {
        controllers().map { c ->
            val meta = c.metadata
            val state = c.playbackState
            val actions = state?.actions ?: 0L
            Session(
                appLabel(c.packageName),
                c.packageName,
                meta?.getString(MediaMetadata.METADATA_KEY_TITLE) ?: "",
                meta?.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: "",
                meta?.getString(MediaMetadata.METADATA_KEY_ALBUM) ?: "",
                state?.state == PlaybackState.STATE_PLAYING,
                actions and PlaybackState.ACTION_PLAY != 0L,
                actions and PlaybackState.ACTION_PAUSE != 0L,
                actions and PlaybackState.ACTION_SKIP_TO_NEXT != 0L,
                actions and PlaybackState.ACTION_SKIP_TO_PREVIOUS != 0L,
                actions and PlaybackState.ACTION_SEEK_TO != 0L,
                meta?.getLong(MediaMetadata.METADATA_KEY_DURATION) ?: 0L,
                state?.position ?: 0L,
            )
        }
    }

    override fun mediaControl(player: String, action: String) {
        safe("control a player", Unit) {
            val key = when (action.lowercase()) {
                "play", "playpause" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
                "next", "nexttrack" -> KeyEvent.KEYCODE_MEDIA_NEXT
                "previous", "prevtrack" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
                "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
                else -> return@safe
            }
            val now = SystemClock.uptimeMillis()
            val down = KeyEvent(now, now, KeyEvent.ACTION_DOWN, key, 0)
            val up = KeyEvent(now, now, KeyEvent.ACTION_UP, key, 0)
            // The named player when it can be found, else whichever player the system routes media keys to.
            val target = try {
                controllers().firstOrNull { it.packageName == player || appLabel(it.packageName) == player }
            } catch (e: Exception) {
                null
            }
            if (target != null) {
                target.dispatchMediaButtonEvent(down)
                target.dispatchMediaButtonEvent(up)
            } else {
                val am = audio ?: return@safe
                am.dispatchMediaKeyEvent(down)
                am.dispatchMediaKeyEvent(up)
            }
        }
    }

    private fun appLabel(pkg: String): String = try {
        val pm = app.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    } catch (e: Exception) {
        pkg
    }

    // ---- Ringing to be found ----

    private var player: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var previousAlarmVolume = -1
    private var blinkOn = false
    private val blink = object : Runnable {
        override fun run() {
            blinkOn = !blinkOn
            setTorchMode(blinkOn)
            main.postDelayed(this, 500)
        }
    }
    private val autoStop = Runnable { ring(false) }

    /** While ringing the torch blinks twice a second; peers hear only its final state (LinkDeviceWatch). */
    @Volatile
    internal var ringing = false
        private set

    @Synchronized
    override fun ring(on: Boolean) {
        safe("stop ringing", Unit) { stopRinging() }
        if (!on) return
        ringing = true
        try {
            val am = audio
            player = MediaPlayer().apply {
                setDataSource(app, Settings.System.DEFAULT_RINGTONE_URI)
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_UNKNOWN)
                        .setFlags(AudioAttributes.FLAG_AUDIBILITY_ENFORCED)
                        .build(),
                )
                isLooping = true
                // On the phone's own speaker even with headphones in, so it can be heard from across the room.
                am?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)?.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }?.let { setPreferredDevice(it) }
                prepare()
            }
            if (am != null) {
                previousAlarmVolume = am.getStreamVolume(AudioManager.STREAM_ALARM)
                am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
            }
            player?.start()
            vibrator = app.getSystemService(Vibrator::class.java)?.takeIf { it.hasVibrator() }?.also {
                // 1 s on, 0.5 s off, repeating.
                it.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 1000, 500), 0))
            }
            blinkOn = false
            main.post(blink)
            // Stops by itself, like the PC's ring (core/platform/windows/ring.rs), rather than waiting to be dismissed.
            main.postDelayed(autoStop, RING_MS)
        } catch (e: Exception) {
            android.util.Log.e(TAG, "Could not ring", e)
            safe("stop ringing", Unit) { stopRinging() }
        }
    }

    private fun stopRinging() {
        main.removeCallbacks(autoStop)
        main.removeCallbacks(blink)
        val wasRinging = ringing
        // Cleared before the torch goes off below, so peers hear that final state.
        ringing = false
        player?.let { p ->
            try {
                if (p.isPlaying) p.stop()
                p.release()
            } catch (e: Exception) {
                // Already stopped or released by the system; the ring is over either way.
            }
        }
        player = null
        if (previousAlarmVolume != -1) {
            audio?.setStreamVolume(AudioManager.STREAM_ALARM, previousAlarmVolume, 0)
            previousAlarmVolume = -1
        }
        vibrator?.let { v -> safe("stop vibrating", Unit) { v.cancel() } }
        vibrator = null
        if (wasRinging) setTorchMode(false)
    }

    // ---- Location ----

    override fun locate(maxAgeMs: ULong, timeoutMs: ULong, precise: Boolean): Located = safe("locate", unavailable("unavailable")) {
        locateNow(maxAgeMs.toLong(), timeoutMs.toLong(), precise)
    }

    private fun granted(permission: String) = app.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    @Suppress("MissingPermission", "DEPRECATION")
    private fun locateNow(maxAgeMs: Long, timeoutMs: Long, precise: Boolean): Located {
        val fine = granted(Manifest.permission.ACCESS_FINE_LOCATION)
        if (!fine && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return unavailable("noPermission")
        val lm = app.getSystemService(LocationManager::class.java) ?: return unavailable("unavailable")
        val last = lastKnown(lm)
        if (last != null && System.currentTimeMillis() - last.time <= maxAgeMs) return fix(last, false)
        if (!lm.isLocationEnabled) return unavailable("off")

        // GPS is the precise one; network (Wi-Fi and cell) answers sooner, and indoors it may be all there is.
        val providers = buildList {
            if (precise && fine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) add(LocationManager.GPS_PROVIDER)
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) add(LocationManager.NETWORK_PROVIDER)
        }
        if (providers.isEmpty()) return last?.let { fix(it, false) } ?: unavailable("unavailable")

        // The location foreground type only for this fix, so it can be taken while Link is in the background.
        LinkForegroundService.beginUse(LinkForegroundService.TYPE_LOCATION)
        val cancel = CancellationSignal()
        val listeners = mutableListOf<LocationListener>()
        val done = CountDownLatch(providers.size)
        val fixes = java.util.Collections.synchronizedList(mutableListOf<Location>())
        try {
            for (provider in providers) {
                val onFix = { l: Location? ->
                    if (l != null) fixes.add(l)
                    done.countDown()
                }
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        lm.getCurrentLocation(provider, cancel, app.mainExecutor) { onFix(it) }
                    } else {
                        // Every method implemented: before API 30 the others are not default methods.
                        val listener = object : LocationListener {
                            override fun onLocationChanged(location: Location) = onFix(location)
                            override fun onStatusChanged(p: String?, status: Int, extras: android.os.Bundle?) {}
                            override fun onProviderEnabled(p: String) {}
                            override fun onProviderDisabled(p: String) {}
                        }
                        listeners.add(listener)
                        lm.requestSingleUpdate(provider, listener, Looper.getMainLooper())
                    }
                } catch (e: Exception) {
                    android.util.Log.w(TAG, "Could not ask $provider for a fix", e)
                    onFix(null)
                }
            }
            done.await(timeoutMs, TimeUnit.MILLISECONDS)
        } finally {
            cancel.cancel()
            for (l in listeners) safe("stop a location request", Unit) { lm.removeUpdates(l) }
            LinkForegroundService.endUse(LinkForegroundService.TYPE_LOCATION)
        }
        val best = synchronized(fixes) { fixes.minByOrNull { if (it.hasAccuracy()) it.accuracy else Float.MAX_VALUE } }
        // No fresh fix in time (indoors, no sky): the last one remembered still tells where the phone was.
        return best?.let { fix(it, true) } ?: last?.let { fix(it, false) } ?: unavailable("unavailable")
    }

    /** The newest fix any provider still remembers; never switches GPS on. */
    @Suppress("MissingPermission")
    private fun lastKnown(lm: LocationManager): Location? =
        lm.getProviders(true).mapNotNull { p ->
            try {
                lm.getLastKnownLocation(p)
            } catch (e: Exception) {
                null
            }
        }.maxByOrNull { it.time }

    private fun fix(l: Location, fresh: Boolean): Located {
        val body = JSONObject()
            .put("status", "fix")
            .put("latitude", l.latitude)
            .put("longitude", l.longitude)
            .put("provider", when (l.provider) {
                LocationManager.GPS_PROVIDER -> "gps"
                LocationManager.NETWORK_PROVIDER -> "network"
                else -> ""
            })
            .put("time", l.time)
            .put("fresh", fresh)
        if (l.hasAccuracy()) body.put("accuracy", l.accuracy.toDouble())
        if (l.hasSpeed()) body.put("speed", l.speed.toDouble())
        return Located.Fix(body.toString())
    }

    private fun unavailable(status: String): Located = Located.Unavailable(status)

    // ---- Torch ----

    /** The torch as the torch callback last reported it (or as Link last set it); null until known. */
    @Volatile
    internal var torchState: Boolean? = null

    private val flashId: String? by lazy {
        try {
            val cm = app.getSystemService(CameraManager::class.java)
            cm?.cameraIdList?.firstOrNull { cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
        } catch (e: Exception) {
            null
        }
    }

    override fun torch(): Boolean? = if (flashId == null) null else torchState

    override fun setTorch(on: Boolean): Boolean = safe("switch the torch", false) {
        // A torch switched while ringing stays as set, so the blinking stops with the ring.
        if (ringing) ring(false)
        setTorchMode(on)
    }

    private fun setTorchMode(on: Boolean): Boolean {
        val id = flashId ?: return false
        return try {
            app.getSystemService(CameraManager::class.java)?.setTorchMode(id, on) ?: return false
            torchState = on
            true
        } catch (e: Exception) {
            android.util.Log.w(TAG, "Could not switch the torch", e)
            false
        }
    }

    // ---- Do Not Disturb ----

    override fun dnd(): DndState? = safe("read Do Not Disturb", null) {
        val nm = app.getSystemService(NotificationManager::class.java) ?: return@safe null
        DndState(nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL, nm.isNotificationPolicyAccessGranted)
    }

    override fun setDnd(on: Boolean): Boolean = safe("set Do Not Disturb", false) {
        val nm = app.getSystemService(NotificationManager::class.java) ?: return@safe false
        if (!nm.isNotificationPolicyAccessGranted) return@safe false
        nm.setInterruptionFilter(if (on) NotificationManager.INTERRUPTION_FILTER_PRIORITY else NotificationManager.INTERRUPTION_FILTER_ALL)
        true
    }

    // ---- Notifications and calls ----

    override fun replyNotification(replyId: String, message: String): Boolean =
        safe("reply to a notification", false) { LinkPhoneNotifications.reply(app, replyId, message) }

    @Suppress("MissingPermission", "DEPRECATION")
    override fun callAction(action: String): Boolean = safe("act on the call", false) {
        when (action.lowercase()) {
            "mute" -> silenceRinger()
            "reject", "decline" -> {
                // If the call cannot be ended, at least it stops ringing.
                endCall() || run { silenceRinger(); false }
            }
            "accept" -> telecom()?.let { tm -> tm.acceptRingingCall(); true } ?: false
            else -> false
        }
    }

    /** TelecomManager when Link may answer and end calls, else null. */
    private fun telecom(): TelecomManager? =
        if (granted(Manifest.permission.ANSWER_PHONE_CALLS)) app.getSystemService(TelecomManager::class.java) else null

    @Suppress("MissingPermission", "DEPRECATION")
    private fun endCall(): Boolean = try {
        telecom()?.endCall() ?: false
    } catch (e: Exception) {
        android.util.Log.w(TAG, "Could not end the call", e)
        false
    }

    // Set when Link muted the ring stream, so restoreRinger unmutes it once the call is answered or over;
    // otherwise the phone would stay silent for every later call.
    @Volatile
    private var ringerMutedByLink = false

    private fun silenceRinger(): Boolean {
        val am = audio ?: return false
        // A ringer the user had already muted is left for them to unmute.
        val alreadyMuted = am.isStreamMute(AudioManager.STREAM_RING)
        am.adjustStreamVolume(AudioManager.STREAM_RING, AudioManager.ADJUST_MUTE, 0)
        if (!alreadyMuted) ringerMutedByLink = true
        return true
    }

    /** Unmutes the ring stream if a peer muted it; called when the call is answered or ends. */
    internal fun restoreRinger() {
        if (!ringerMutedByLink) return
        ringerMutedByLink = false
        safe("restore the ringer", Unit) { audio?.adjustStreamVolume(AudioManager.STREAM_RING, AudioManager.ADJUST_UNMUTE, 0) }
    }

    // ---- Apps ----

    /** Every app with a launcher entry (TV or normal), Link included, sorted by name. */
    override fun apps(): List<PhoneApp> = safe("list the apps", emptyList()) {
        val pm = app.packageManager
        val byPackage = LinkedHashMap<String, PhoneApp>()
        for (category in arrayOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)) {
            for (info in pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(category), 0)) {
                val pkg = info.activityInfo.packageName
                if (pkg in byPackage) continue
                try {
                    byPackage[pkg] = PhoneApp(pkg, info.loadLabel(pm).toString(), png(info.loadIcon(pm), APP_ICON_PX))
                } catch (e: Exception) {
                    android.util.Log.w(TAG, "Skipping $pkg", e)
                }
            }
        }
        byPackage.values.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.label })
    }

    override fun launchApp(`package`: String): Boolean = safe("open an app", false) {
        if (`package`.isEmpty()) return@safe false
        val pm = app.packageManager
        val intent = pm.getLeanbackLaunchIntentForPackage(`package`) ?: pm.getLaunchIntentForPackage(`package`) ?: return@safe false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        main.post {
            try {
                app.startActivity(intent)
            } catch (e: Exception) {
                android.util.Log.w(TAG, "Could not open ${`package`}", e)
            }
        }
        true
    }

    private inline fun <T> safe(what: String, fallback: T, call: () -> T): T = try {
        call()
    } catch (t: Throwable) {
        android.util.Log.w(TAG, "Could not $what", t)
        fallback
    }

    companion object {
        private const val TAG = "LinkDevice"
        private const val RING_MS = 60_000L
        private const val APP_ICON_PX = 72

        // The phone's streams a peer may change, as id, name and stream; "ring" and "system" are also accepted
        // when setting (stream()).
        private val SINKS = listOf(
            Triple("media", "Media", AudioManager.STREAM_MUSIC),
            Triple("notification", "Notification", AudioManager.STREAM_NOTIFICATION),
            Triple("alarm", "Alarm", AudioManager.STREAM_ALARM),
        )

        internal fun png(drawable: android.graphics.drawable.Drawable?, px: Int, quality: Int = 100): ByteArray? {
            drawable ?: return null
            val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
            drawable.setBounds(0, 0, px, px)
            drawable.draw(Canvas(bitmap))
            val out = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, quality, out)
            bitmap.recycle()
            return out.toByteArray()
        }
    }
}
