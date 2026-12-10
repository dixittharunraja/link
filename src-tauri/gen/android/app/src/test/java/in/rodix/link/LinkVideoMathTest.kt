package `in`.rodix.link

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkVideoMathTest {
    @Test
    fun aScreenIsShrunkByItsEdgesToEvenSizes() {
        // A portrait phone (1080 x 2400) into full HD by long and short edge: 0.8.
        assertEquals(864 to 1920, LinkVideoMath.fitEven(1080, 2400, 1920, 1080))
        // Already small enough: kept, an odd edge made even.
        assertEquals(1280 to 720, LinkVideoMath.fitEven(1281, 721, 1920, 1080))
        // Never enlarged, never zero.
        assertEquals(2 to 2, LinkVideoMath.fitEven(1, 1, 1920, 1080))
    }

    @Test
    fun aPortraitScreenShrinksUntilTheEncoderTakesIt() {
        // Many encoders take 1920 x 1080 but not 1080 wide x 1920 high.
        val takes = { w: Int, h: Int -> w <= 1920 && h <= 1088 }
        val (w, h) = LinkVideoMath.fitSupported(1080, 2400, 1920, 1080, takes)
        assertTrue("$w x $h", takes(w, h))
        assertEquals(0, w % 2)
        assertEquals(0, h % 2)
        assertEquals(1080.0 / 2400, w.toDouble() / h, 0.01)
        // One the encoder already takes is the plain fit.
        assertEquals(864 to 1920, LinkVideoMath.fitSupported(1080, 2400, 1920, 1080) { _, _ -> true })
        // One it never takes is still the plain fit: the encoder then reports its own failure.
        assertEquals(864 to 1920, LinkVideoMath.fitSupported(1080, 2400, 1920, 1080) { _, _ -> false })
    }

    @Test
    fun aKeyframeGetsTheParameterSetsOnce() {
        val sps = byteArrayOf(0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2)
        val idr = byteArrayOf(0, 0, 0, 1, 0x65, 9)
        assertArrayEquals(sps + idr, LinkVideoMath.withParameterSets(idr, sps))
        // One that already starts with its SPS is left alone, and so is one with none saved.
        assertArrayEquals(sps + idr, LinkVideoMath.withParameterSets(sps + idr, sps))
        assertArrayEquals(idr, LinkVideoMath.withParameterSets(idr, null))
        // A three-byte start code counts too.
        val short = byteArrayOf(0, 0, 1, 0x67, 1)
        assertArrayEquals(short, LinkVideoMath.withParameterSets(short, sps))
    }
}
