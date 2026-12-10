package `in`.rodix.link

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The presenter's red dot over whatever app is in front, the phone's twin of core/platform/windows/presenter.rs: click-through,
 * hidden half a second after the last move. Moves arrive many times a second off the main thread; they only
 * update the position, and one pending redraw on the main thread draws the latest, so moves faster than the
 * screen refreshes fold together. Holds the application context only.
 */
internal class PresenterDot(private val app: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val windows = app.getSystemService(WindowManager::class.java)
    private val hideLater = Runnable { hide() }
    private val redrawPending = AtomicBoolean()
    private val redraw = Runnable {
        redrawPending.set(false)
        show()
        place()
    }

    @Volatile private var x = 0.5f
    @Volatile private var y = 0.5f

    // Only touched on the main thread.
    private var view: View? = null
    private var params: WindowManager.LayoutParams? = null

    /** Moves by a fraction of the screen's width (dx) and of its width again downwards (dy), as on a PC. */
    fun move(dx: Double, dy: Double) {
        val metrics = app.resources.displayMetrics
        val aspect = metrics.widthPixels.toDouble() / metrics.heightPixels.coerceAtLeast(1)
        synchronized(this) {
            x = (x + dx).toFloat().coerceIn(0f, 1f)
            y = (y + dy * aspect).toFloat().coerceIn(0f, 1f)
        }
        if (redrawPending.compareAndSet(false, true)) main.post(redraw)
        main.removeCallbacks(hideLater)
        main.postDelayed(hideLater, HIDE_AFTER_MS)
    }

    fun hide() {
        main.post {
            main.removeCallbacks(hideLater)
            main.removeCallbacks(redraw)
            redrawPending.set(false)
            view?.let { runCatching { windows?.removeView(it) } }
            view = null
        }
    }

    private fun show() {
        if (view != null || windows == null) return
        val size = (DOT_DP * app.resources.displayMetrics.density).toInt()
        val dot = FrameLayout(app).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.argb(217, 255, 0, 0))
            }
        }
        val layout = WindowManager.LayoutParams(
            size, size, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START }
        try {
            windows.addView(dot, layout)
            view = dot
            params = layout
        } catch (e: Exception) {
            android.util.Log.e("PresenterDot", "Could not show the dot", e)
        }
    }

    private fun place() {
        val dot = view ?: return
        val layout = params ?: return
        val metrics = app.resources.displayMetrics
        layout.x = (x * metrics.widthPixels).toInt() - layout.width / 2
        layout.y = (y * metrics.heightPixels).toInt() - layout.height / 2
        runCatching { windows?.updateViewLayout(dot, layout) }
    }

    private companion object {
        const val DOT_DP = 14
        const val HIDE_AFTER_MS = 500L
    }
}
