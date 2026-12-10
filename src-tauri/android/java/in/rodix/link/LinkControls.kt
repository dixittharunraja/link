package `in`.rodix.link

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import app.tauri.plugin.JSObject
import uniffi.app_lib.Button
import uniffi.app_lib.Controls
import uniffi.app_lib.InputEvent
import uniffi.app_lib.ScreenSize

/**
 * The phone's controls for the Rust core (core/platform, `Controls`): input another device sends lands through
 * the accessibility service (a normal app cannot inject events), the presenter's dot is an overlay window,
 * rumble through the vibrator. Events arrive parsed and permission-checked
 * (core/input_line.rs). `input` is on the hot path and only posts work.
 */
class LinkControls(context: Context) : Controls {
    private val app = context.applicationContext
    private val dot = PresenterDot(app)

    override fun input(event: InputEvent) {
        when (event) {
            is InputEvent.Move -> pointer("move", event.dx, event.dy)
            is InputEvent.Scroll -> pointer("scroll", event.dx, event.dy)
            is InputEvent.Click -> when (event.button) {
                Button.DOUBLE -> repeat(2) { pointer("click", button = "left") }
                else -> pointer("click", button = event.button.name.lowercase())
            }
            is InputEvent.Hold -> pointer(if (event.down) "hold" else "release")
            is InputEvent.Abs -> screen().let { LinkPointer.moveTo((event.x * it[0]).toFloat(), (event.y * it[1]).toFloat()) }
            is InputEvent.SetPos -> LinkPointer.moveTo(event.x.toFloat(), event.y.toFloat())
            is InputEvent.Touch -> LinkPointer.touch(app, event.down)
            is InputEvent.Text -> RemoteTyping.offer(app, event.text, null)
            is InputEvent.Key -> RemoteTyping.offer(app, null, event.key)
            // Undo and redo have no system-wide action on a phone.
            InputEvent.Undo, InputEvent.Redo -> {}
        }
    }

    override fun screenSize(): ScreenSize = screen().let { ScreenSize(it[0].toDouble(), it[1].toDouble()) }

    override fun presenterMove(dx: Double, dy: Double) {
        if (overlayAllowed()) dot.move(dx, dy) else toPage(dx, dy, false)
    }

    override fun presenterStop() {
        dot.hide()
        toPage(0.0, 0.0, true)
    }

    override fun overlayAllowed(): Boolean = Settings.canDrawOverlays(app)

    override fun requestOverlay() {
        try {
            app.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + app.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            android.util.Log.w(TAG, "No overlay settings screen", e)
        }
    }

    override fun vibrate(amplitude: UByte, durationMs: UInt) {
        val vibrator = app.getSystemService(Vibrator::class.java) ?: return
        if (amplitude.toInt() == 0) return vibrator.cancel()
        if (vibrator.hasVibrator()) vibrator.vibrate(VibrationEffect.createOneShot(durationMs.toLong(), amplitude.toInt().coerceIn(1, 255)))
    }

    private fun screen(): IntArray = LinkScreen.realSize(app)

    private fun pointer(action: String, dx: Double = 0.0, dy: Double = 0.0, button: String = "left") {
        LinkPointer.handle(app, org.json.JSONObject().put("action", action).put("dx", dx).put("dy", dy).put("button", button))
    }

    /** Without "draw over other apps" the dot is drawn inside Link's own page (PresenterDotOverlay.tsx). */
    private fun toPage(dx: Double, dy: Double, stop: Boolean) {
        val data = JSObject().put("deviceId", "presenter").put("dx", dx).put("dy", dy).put("stop", stop)
        LinkRustCore.emitUiEvent("presenter-position", data)
    }

    private companion object {
        const val TAG = "LinkControls"
    }
}
