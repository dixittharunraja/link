package in.rodix.link;

import in.rodix.link.crypto.LinkGuestCode;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class LinkGuestCodeTest {
    // Shared vector: core/tests/guest.rs asserts the same bytes give the same code, so the two apps cannot drift.
    private static final byte[] EXPORTED = {
        (byte) 0xa7, 0x3c, 0x09, (byte) 0xf1, 0x5e, 0x00, (byte) 0xff, 0x12,
        0x34, 0x56, 0x78, (byte) 0x9a, (byte) 0xbc, (byte) 0xde, (byte) 0xf0, 0x01,
    };

    @Test
    public void theCodeIsTheFirstFourExportedBytesInUppercaseHex() {
        assertEquals("A73C09F1", LinkGuestCode.format(EXPORTED));
    }

    @Test
    public void theExporterIsAskedForTheAgreedLabelNoContextAndSixteenBytes() {
        String code = LinkGuestCode.compute((label, context, length) -> {
            assertEquals("EXPORTER-link-guest-code-v1", label);
            assertNull(context);
            assertEquals(16, length);
            return EXPORTED;
        });
        assertEquals("A73C09F1", code);
    }

    @Test
    public void nothingExportedMeansNoCode() {
        assertNull(LinkGuestCode.compute((label, context, length) -> null));
        assertNull(LinkGuestCode.compute((label, context, length) -> new byte[4]));
        assertNull(LinkGuestCode.compute((label, context, length) -> { throw new javax.net.ssl.SSLException("not done"); }));
    }
}
