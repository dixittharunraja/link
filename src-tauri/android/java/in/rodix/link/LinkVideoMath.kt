package `in`.rodix.link

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** The pure parts of LinkVideo, tested on the JVM. */
object LinkVideoMath {
    /** [width] × [height] shrunk (never enlarged) so its long edge fits [maxLong] and its short edge [maxShort], in
     *  the even sizes H.264 4:2:0 needs. */
    fun fitEven(width: Int, height: Int, maxLong: Int, maxShort: Int): Pair<Int, Int> {
        val long = max(width, height).coerceAtLeast(1).toDouble()
        val short = min(width, height).coerceAtLeast(1).toDouble()
        val scale = min(min(maxLong / long, maxShort / short), 1.0)
        val even = { v: Int -> ((v * scale).roundToInt()).coerceAtLeast(2) and 1.inv() }
        return even(width) to even(height)
    }

    /** [fitEven], shrunk further in steps until [supports] takes the size (an encoder's height cap is often below
     *  its width cap, so a portrait screen may not fit at the limit). None taken: the plain fit, and the encoder says why. */
    fun fitSupported(width: Int, height: Int, maxLong: Int, maxShort: Int, supports: (Int, Int) -> Boolean): Pair<Int, Int> {
        val first = fitEven(width, height, maxLong, maxShort)
        var long = maxLong.toDouble()
        var short = maxShort.toDouble()
        var size = first
        while (!supports(size.first, size.second)) {
            if (max(size.first, size.second) <= MIN_EDGE) return first
            long *= SHRINK_STEP
            short *= SHRINK_STEP
            size = fitEven(width, height, long.toInt(), short.toInt())
        }
        return size
    }

    private const val SHRINK_STEP = 0.9
    private const val MIN_EDGE = 160

    /** A keyframe as a viewer can start from: led by the encoder's SPS and PPS ([config], Annex B), unless it already
     *  starts with an SPS or none was saved. */
    fun withParameterSets(frame: ByteArray, config: ByteArray?): ByteArray {
        if (config == null || startsWithSps(frame)) return frame
        return config + frame
    }

    private fun startsWithSps(frame: ByteArray): Boolean {
        val header = when {
            frame.size > 4 && frame[0] == 0.toByte() && frame[1] == 0.toByte() && frame[2] == 0.toByte() && frame[3] == 1.toByte() -> 4
            frame.size > 3 && frame[0] == 0.toByte() && frame[1] == 0.toByte() && frame[2] == 1.toByte() -> 3
            else -> return false
        }
        return frame[header].toInt() and 0x1f == 7
    }
}
