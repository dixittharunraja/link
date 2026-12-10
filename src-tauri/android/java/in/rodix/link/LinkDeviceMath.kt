package `in`.rodix.link

import java.util.Locale
import kotlin.math.roundToInt

/** The pure parts of LinkDevice, tested on the JVM. */
object LinkDeviceMath {
    // AudioManager.RINGER_MODE_SILENT / _VIBRATE, copied so this stays free of Android classes.
    const val RINGER_MODE_SILENT = 0
    const val RINGER_MODE_VIBRATE = 1

    /** The permission keys this device carries out beyond the core's. A TV has no phone line and no flash; the
     *  camera only where there is one, so a peer never shows a camera that cannot start. */
    fun featureKeys(isTv: Boolean, hasCamera: Boolean): List<String> {
        val all = listOf("systemvolume", "lock", "mpris", "clipboard", "location", "flashlight", "dnd", "telephony", "notification", "camera")
        return all.filter { (!isTv || (it != "telephony" && it != "flashlight")) && (hasCamera || it != "camera") }
    }

    /** A 0-100 volume as a step of a stream with [max] steps. Rounded, not floored: a peer's slider sends back
     *  the percentage it was shown, and flooring would lower the volume a step on every such round trip. */
    fun percentToIndex(percent: Int, max: Int): Int {
        if (max <= 0) return 0
        return (percent.coerceIn(0, 100) * max / 100.0).roundToInt().coerceIn(0, max)
    }

    /** A stream's step as 0-100, because stream ranges differ between devices. */
    fun indexToPercent(index: Int, max: Int): Int {
        if (max <= 0) return 0
        return (index.coerceIn(0, max) * 100.0 / max).roundToInt()
    }

    /** The ringer mode that mutes the ringer on a phone by [manufacturer]. On these vendors silent mode is tied
     *  to the alert slider and turns Do Not Disturb on, so muting vibrates instead. */
    fun ringerModeForMute(manufacturer: String): Int =
        if (manufacturer.lowercase(Locale.ROOT) in VIBRATE_VENDORS) RINGER_MODE_VIBRATE else RINGER_MODE_SILENT

    private val VIBRATE_VENDORS = setOf("oneplus", "oppo", "realme")
}
