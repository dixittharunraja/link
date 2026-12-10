package `in`.rodix.link

import org.junit.Assert.assertEquals
import org.junit.Test

class LinkDeviceMathTest {
    @Test
    fun aPercentageMapsToAStreamStepAndBack() {
        assertEquals(0, LinkDeviceMath.percentToIndex(0, 15))
        assertEquals(8, LinkDeviceMath.percentToIndex(50, 15))
        assertEquals(15, LinkDeviceMath.percentToIndex(100, 15))
        assertEquals(0, LinkDeviceMath.indexToPercent(0, 15))
        assertEquals(53, LinkDeviceMath.indexToPercent(8, 15))
        assertEquals(100, LinkDeviceMath.indexToPercent(15, 15))
        // The percentage a peer was shown, sent back, lands on the same step (no drift).
        assertEquals(8, LinkDeviceMath.percentToIndex(LinkDeviceMath.indexToPercent(8, 15), 15))
        // A stream with no steps, or out-of-range input, stays in range.
        assertEquals(0, LinkDeviceMath.percentToIndex(50, 0))
        assertEquals(15, LinkDeviceMath.percentToIndex(150, 15))
    }

    @Test
    fun mutingVibratesOnVendorsWhoseSilentModeIsDoNotDisturb() {
        assertEquals(1, LinkDeviceMath.ringerModeForMute("OnePlus"))
        assertEquals(1, LinkDeviceMath.ringerModeForMute("REALME"))
        assertEquals(1, LinkDeviceMath.ringerModeForMute("oppo"))
        assertEquals(0, LinkDeviceMath.ringerModeForMute("Google"))
    }

    @Test
    fun aDeviceWithACameraOffersItAndATvOffersNoPhoneLineOrFlash() {
        val phone = LinkDeviceMath.featureKeys(isTv = false, hasCamera = true)
        assert("camera" in phone && "telephony" in phone && "flashlight" in phone)
        assert("camera" !in LinkDeviceMath.featureKeys(isTv = false, hasCamera = false))
        val tv = LinkDeviceMath.featureKeys(isTv = true, hasCamera = false)
        assert("telephony" !in tv && "flashlight" !in tv && "systemvolume" in tv)
    }
}
