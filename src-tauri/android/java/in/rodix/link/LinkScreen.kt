package `in`.rodix.link

import android.content.Context
import android.os.Build
import android.util.DisplayMetrics
import android.view.WindowManager

/** The phone's whole physical screen, which a shared picture and a viewer's 0..1 positions both cover. */
object LinkScreen {
    /** Width and height in pixels, in the current orientation. */
    @JvmStatic
    fun realSize(context: Context): IntArray {
        try {
            val windows = context.getSystemService(WindowManager::class.java)
            if (windows != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val bounds = windows.maximumWindowMetrics.bounds
                    if (bounds.width() > 0 && bounds.height() > 0) return intArrayOf(bounds.width(), bounds.height())
                } else {
                    val real = DisplayMetrics()
                    @Suppress("DEPRECATION")
                    windows.defaultDisplay.getRealMetrics(real)
                    if (real.widthPixels > 0 && real.heightPixels > 0) return intArrayOf(real.widthPixels, real.heightPixels)
                }
            }
        } catch (e: Exception) {
            // Fall back to the app's own size below.
        }
        val metrics = context.resources.displayMetrics
        return intArrayOf(metrics.widthPixels, metrics.heightPixels)
    }
}
