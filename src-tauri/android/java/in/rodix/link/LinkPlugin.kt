package `in`.rodix.link

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * The screen's side of the app: what needs the activity (runtime permission prompts, the special-access settings
 * pages, immersive mode, the system bars, files shared in). The page calls these through Rust commands
 * (commands/phone.rs), as on a desktop; everything else is the Rust core's, which runs with or without a screen.
 */
@TauriPlugin(
    permissions = [
        // Bundled with READ_CALL_LOG: since Android 10, EXTRA_INCOMING_NUMBER is stripped from the phone-state
        // broadcast for apps without it, so caller ID silently breaks even though READ_PHONE_STATE is granted.
        Permission(
            alias = "phoneState",
            strings = [Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_CALL_LOG, Manifest.permission.ANSWER_PHONE_CALLS],
        ),
        Permission(alias = "contacts", strings = [Manifest.permission.READ_CONTACTS]),
        Permission(alias = "notifications", strings = ["android.permission.POST_NOTIFICATIONS"]),
        // Audio capture (LinkAudio.kt): the mic, and playback capture on top of the MediaProjection consent.
        Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO]),
        Permission(alias = "camera", strings = [Manifest.permission.CAMERA]),
        // Android 10 only: before "All files access" existed, file browsing (core/fs_server.rs) needs the legacy
        // storage permissions, declared with maxSdkVersion="29" in the manifest.
        Permission(alias = "storage", strings = [Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE]),
        // Locate (LinkDevice.kt): a paired device allowed to may ask where this one is.
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        // "Allow all the time": a fix while the phone is locked and Link is closed. Android grants it only after
        // "location", on a separate settings page, so it is asked for on its own.
        Permission(alias = "backgroundLocation", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
    ],
)
class LinkPlugin(private val activity: Activity) : Plugin(activity) {
    override fun load(webView: WebView) {
        LinkProcess.ensureStarted(activity)
    }

    override fun onResume(activity: AppCompatActivity) {
        super.onResume(activity)
        LinkRustCore.emitUiEvent("app-resumed", JSObject())
        LinkRustCore.appInUse()
    }

    private val context get() = activity.applicationContext

    private fun granted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun answer(invoke: Invoke, key: String, value: Boolean) = invoke.resolve(JSObject().put(key, value))

    /** Opens a settings page; the page re-reads the state when the app comes back. */
    private fun open(invoke: Invoke, vararg intents: Intent) {
        for (intent in intents) {
            try {
                activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                invoke.resolve()
                return
            } catch (e: Exception) {
                android.util.Log.w(TAG, "No screen for ${intent.action}", e)
            }
        }
        invoke.reject("This settings page is not available on this phone")
    }

    private fun packageUri() = Uri.parse("package:${context.packageName}")

    // ---- special access ----

    @Command
    fun checkNotificationAccess(invoke: Invoke) =
        answer(invoke, "enabled", NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName))

    @Command
    fun requestNotificationAccess(invoke: Invoke) = open(invoke, Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS"))

    // MANAGE_EXTERNAL_STORAGE ("All files access"): on Android 11+ scoped storage returns empty listings outside
    // the app's own collections. It cannot be asked for at runtime; the user turns it on in Settings. Android 10
    // has no such screen: there the legacy storage grant (with requestLegacyExternalStorage) does it.
    @Command
    fun checkAllFilesAccess(invoke: Invoke) = answer(
        invoke,
        "enabled",
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) getPermissionState("storage") == PermissionState.GRANTED
        else Environment.isExternalStorageManager(),
    )

    @Command
    fun requestAllFilesAccess(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            if (getPermissionState("storage") == PermissionState.GRANTED) invoke.resolve()
            else requestPermissionForAlias("storage", invoke, "storagePermissionAnswered")
            return
        }
        open(
            invoke,
            Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).setData(packageUri()),
            Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION),
        )
    }

    /** Android 10's storage prompt was answered; the page re-reads checkAllFilesAccess, so a denial needs no error. */
    @PermissionCallback
    fun storagePermissionAnswered(invoke: Invoke) = invoke.resolve()

    @Command
    fun checkDndPermission(invoke: Invoke) {
        val nm = context.getSystemService(android.app.NotificationManager::class.java)
        answer(invoke, "granted", nm?.isNotificationPolicyAccessGranted == true)
    }

    // The same page grants and revokes it.
    @Command
    fun requestDndPermission(invoke: Invoke) = open(invoke, Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))

    @Command
    fun isBatteryOptimizationIgnored(invoke: Invoke) {
        val pm = context.getSystemService(PowerManager::class.java)
        answer(invoke, "isIgnoring", pm?.isIgnoringBatteryOptimizations(context.packageName) == true)
    }

    @Command
    fun requestIgnoreBatteryOptimizations(invoke: Invoke) {
        val pm = context.getSystemService(PowerManager::class.java)
        if (pm?.isIgnoringBatteryOptimizations(context.packageName) != true) {
            open(
                invoke,
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).setData(packageUri()),
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            )
        } else {
            // Revoking or viewing: the list, which takes no package.
            open(
                invoke,
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(packageUri()),
            )
        }
    }

    // Remote Input (RemoteTyping, LinkAccessibilityService) needs the accessibility service. Android has no prompt
    // for it, so this opens the Accessibility settings.
    @Command
    fun checkAccessibility(invoke: Invoke) {
        val enabled = try {
            val services = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
            services?.contains("${context.packageName}/${LinkAccessibilityService::class.java.name}") == true
        } catch (e: Exception) {
            android.util.Log.e(TAG, "Could not read the accessibility services", e)
            false
        }
        answer(invoke, "enabled", enabled)
    }

    @Command
    fun requestAccessibility(invoke: Invoke) = open(invoke, Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))

    @Command
    fun openAppSettings(invoke: Invoke) =
        open(invoke, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(Uri.fromParts("package", context.packageName, null)))

    /** Whether this phone may report its position: precise or approximate, and "all the time". */
    @Command
    fun getLocationAccess(invoke: Invoke) {
        val fine = granted(Manifest.permission.ACCESS_FINE_LOCATION)
        invoke.resolve(
            JSObject()
                .put("granted", fine || granted(Manifest.permission.ACCESS_COARSE_LOCATION))
                .put("precise", fine)
                .put("background", granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)),
        )
    }

    // ---- QR codes ----

    /**
     * Scans one QR code with Google Play services' scanner: its own full-screen camera, no camera permission
     * needed. Answers {text}, {cancelled: true}, or {unavailable: true} where Play services or its scanner module
     * is missing, and the page then scans with its own camera view.
     */
    @Command
    fun scanQr(invoke: Invoke) {
        val options = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .enableAutoZoom()
            .build()
        try {
            GmsBarcodeScanning.getClient(activity, options).startScan()
                .addOnSuccessListener { code -> invoke.resolve(JSObject().put("text", code.rawValue ?: "")) }
                .addOnCanceledListener { invoke.resolve(JSObject().put("cancelled", true)) }
                .addOnFailureListener { invoke.resolve(JSObject().put("unavailable", true)) }
        } catch (_: Exception) {
            invoke.resolve(JSObject().put("unavailable", true))
        }
    }

    // ---- the window ----

    @Command
    fun minimizeApp(invoke: Invoke) {
        activity.moveTaskToBack(true)
        invoke.resolve()
    }

    @Command
    fun setImmersiveMode(invoke: Invoke) {
        val enabled = invoke.getArgs().getBoolean("enabled", false)
        activity.runOnUiThread {
            try {
                val window = activity.window
                // With the status bar hidden, Android keeps the app out of the camera cutout, leaving a black band
                // where the bar was. Draw into it while full screen, and go back to the default afterwards.
                val attrs = window.attributes
                val mode = when {
                    !enabled -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    else -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
                if (attrs.layoutInDisplayCutoutMode != mode) {
                    attrs.layoutInDisplayCutoutMode = mode
                    window.attributes = attrs
                }
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                if (enabled) {
                    controller.hide(WindowInsetsCompat.Type.systemBars())
                    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                } else {
                    controller.show(WindowInsetsCompat.Type.systemBars())
                }
            } catch (e: Exception) {
                android.util.Log.e(TAG, "Could not set immersive mode", e)
            }
        }
        invoke.resolve()
    }

    // Remote Control's full-screen mirror needs edge touches, but gesture navigation claims edge swipes even in
    // immersive mode. Excluding the whole view gives them to the WebView; the page clears it when it closes.
    private var gestureExclusion: View.OnLayoutChangeListener? = null

    @Command
    fun setSystemGestureExclusion(invoke: Invoke) {
        val enabled = invoke.getArgs().getBoolean("enabled", false)
        activity.runOnUiThread {
            try {
                val decor = activity.window.decorView
                gestureExclusion?.let(decor::removeOnLayoutChangeListener)
                gestureExclusion = null
                if (enabled) {
                    // The rectangle follows the view's size: the session rotates to landscape after this is set.
                    val follow = View.OnLayoutChangeListener { v, l, t, r, b, _, _, _, _ ->
                        v.systemGestureExclusionRects = listOf(Rect(0, 0, r - l, b - t))
                    }
                    gestureExclusion = follow
                    decor.addOnLayoutChangeListener(follow)
                    decor.post { decor.systemGestureExclusionRects = listOf(Rect(0, 0, decor.width, decor.height)) }
                } else {
                    decor.systemGestureExclusionRects = emptyList()
                }
            } catch (e: Exception) {
                android.util.Log.e(TAG, "Could not set the system gesture exclusion", e)
            }
        }
        invoke.resolve()
    }

    /** The page asks once at start for the system bars' size; changes come as "system-insets" events. */
    @Command
    fun getSystemInsets(invoke: Invoke) = invoke.resolve(insets(MainActivity.systemInsets()))

    @Command
    fun takePendingSharedFiles(invoke: Invoke) {
        val uris = JSArray()
        synchronized(pendingSharedFiles) {
            pendingSharedFiles.forEach { uris.put(it) }
            pendingSharedFiles.clear()
        }
        invoke.resolve(JSObject().put("uris", uris))
    }

    companion object {
        private const val TAG = "LinkPlugin"

        // Files shared to "File Transfer (Link)" (MainActivity), waiting for the page to take them.
        private val pendingSharedFiles = mutableListOf<String>()

        /** MainActivity got content:// URIs shared in: they wait here, and the page is told to fetch them. */
        @JvmStatic
        fun deliverSharedFiles(uris: List<String>) {
            synchronized(pendingSharedFiles) { pendingSharedFiles.addAll(uris) }
            LinkRustCore.emitUiEvent("shared-files", JSObject())
        }

        /** The system bars changed size (rotation, switching gesture and button navigation). */
        @JvmStatic
        fun systemInsetsChanged(next: IntArray) = LinkRustCore.emitUiEvent("system-insets", insets(next))

        private fun insets(i: IntArray) = JSObject().put("top", i[0]).put("right", i[1]).put("bottom", i[2]).put("left", i[3])
    }
}
