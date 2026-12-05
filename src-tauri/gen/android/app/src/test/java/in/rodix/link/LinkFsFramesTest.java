package in.rodix.link;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;

import org.junit.Test;

// Local JVM tests for the file server's binary framing and request limits (LinkFsFrames). The frame
// layout is shared with core/fs_server.rs and core/fs_client.rs: a big-endian int header length, the
// UTF-8 JSON header, then the payload.
public class LinkFsFramesTest {

    private static ByteBuffer frame(int declaredLen, byte[] header, byte[] payload) {
        ByteBuffer b = ByteBuffer.allocate(4 + header.length + payload.length);
        b.putInt(declaredLen).put(header).put(payload);
        b.flip();
        return b;
    }

    @Test
    public void binaryFrameRoundTripsThroughReadHeader() throws Exception {
        byte[] header = "{\"id\":\"7\",\"success\":true}".getBytes(StandardCharsets.UTF_8);
        byte[] payload = {1, 2, 3, 4, 5};
        ByteBuffer out = LinkFsFrames.binaryFrame(header, payload);
        assertEquals(0, out.position());
        assertEquals(4 + header.length + payload.length, out.limit());
        // Big-endian length first, as the Rust side reads it.
        assertEquals(0, out.get(0));
        assertEquals(header.length, out.getInt(0));

        assertEquals("{\"id\":\"7\",\"success\":true}", LinkFsFrames.readHeader(out));
        byte[] rest = new byte[out.remaining()];
        out.get(rest);
        assertArrayEquals(payload, rest);
    }

    @Test
    public void readHeaderLeavesThePayloadForTheWrite() throws Exception {
        byte[] header = "{\"action\":\"write\"}".getBytes(StandardCharsets.UTF_8);
        ByteBuffer in = frame(header.length, header, new byte[1024]);
        LinkFsFrames.readHeader(in);
        assertEquals(1024, in.remaining());
    }

    @Test
    public void headerIsDecodedAsUtf8() throws Exception {
        byte[] header = "{\"path\":\"/sdcard/Ünïcødé/文件.txt\"}".getBytes(StandardCharsets.UTF_8);
        assertEquals("{\"path\":\"/sdcard/Ünïcødé/文件.txt\"}", LinkFsFrames.readHeader(frame(header.length, header, new byte[0])));
    }

    @Test
    public void emptyHeaderAndEmptyPayloadAreAccepted() throws Exception {
        assertEquals("", LinkFsFrames.readHeader(frame(0, new byte[0], new byte[0])));
    }

    @Test
    public void framesTooShortForTheLengthAreRefused() {
        for (int size = 0; size < 4; size++) {
            try {
                LinkFsFrames.readHeader(ByteBuffer.allocate(size));
                fail("a " + size + "-byte frame was accepted");
            } catch (LinkFsFrames.MalformedFrame expected) {
                assertEquals("too small", expected.getMessage());
            }
        }
    }

    @Test
    public void headerLengthsThatDoNotFitAreRefused() {
        byte[] header = "{}".getBytes(StandardCharsets.UTF_8);
        for (int declared : new int[]{-1, Integer.MIN_VALUE, header.length + 1, Integer.MAX_VALUE}) {
            try {
                LinkFsFrames.readHeader(frame(declared, header, new byte[0]));
                fail("header length " + declared + " was accepted");
            } catch (LinkFsFrames.MalformedFrame expected) {
                // Refused before allocating `declared` bytes.
            }
        }
    }

    @Test
    public void pageWindowSlicesASortedListing() {
        assertArrayEquals(new int[]{0, 10}, LinkFsFrames.pageWindow(10, 0, 0));
        assertArrayEquals(new int[]{0, 4}, LinkFsFrames.pageWindow(10, 0, 4));
        assertArrayEquals(new int[]{8, 10}, LinkFsFrames.pageWindow(10, 8, 4));
        assertArrayEquals(new int[]{3, 10}, LinkFsFrames.pageWindow(10, 3, -5));
    }

    @Test
    public void pageWindowNeverLeavesTheListing() {
        // A listing that shrank between pages, or a hostile offset, gives an empty page.
        assertArrayEquals(new int[]{10, 10}, LinkFsFrames.pageWindow(10, 50, 4));
        assertArrayEquals(new int[]{0, 4}, LinkFsFrames.pageWindow(10, -3, 4));
        assertArrayEquals(new int[]{0, 0}, LinkFsFrames.pageWindow(0, 0, 0));
        // start + limit does not overflow int.
        assertArrayEquals(new int[]{5, 10}, LinkFsFrames.pageWindow(10, 5, Integer.MAX_VALUE));
    }

    @Test
    public void readLengthStopsAtTheEndOfTheFile() {
        assertEquals(1024, LinkFsFrames.readLength(10_000, 0, 1024));
        assertEquals(16, LinkFsFrames.readLength(10_000, 9_984, 1024));
        assertEquals(0, LinkFsFrames.readLength(10_000, 10_000, 1024));
        assertEquals(0, LinkFsFrames.readLength(10_000, 20_000, 1024));
        assertEquals(0, LinkFsFrames.readLength(10_000, 0, -1));
        // Files over 2 GB: the remaining length is a long, the result fits the request.
        assertEquals(1 << 20, LinkFsFrames.readLength(5L << 30, 3L << 30, 1 << 20));
    }

    @Test
    public void thumbnailRequestsAreClamped() {
        assertEquals(64, LinkFsFrames.clampThumbSide(1));
        assertEquals(256, LinkFsFrames.clampThumbSide(256));
        assertEquals(4096, LinkFsFrames.clampThumbSide(100_000));
        assertEquals(30, LinkFsFrames.clampJpegQuality(0));
        assertEquals(70, LinkFsFrames.clampJpegQuality(70));
        assertEquals(95, LinkFsFrames.clampJpegQuality(100));
    }

    @Test
    public void sampleSizeKeepsTheLongestSideAtLeastTheTarget() {
        assertEquals(1, LinkFsFrames.sampleSize(256, 256, 256));
        assertEquals(1, LinkFsFrames.sampleSize(511, 300, 256));
        assertEquals(2, LinkFsFrames.sampleSize(512, 300, 256));
        assertEquals(8, LinkFsFrames.sampleSize(4000, 3000, 256));
        assertEquals(8, LinkFsFrames.sampleSize(3000, 4000, 256));
        assertEquals(1, LinkFsFrames.sampleSize(100, 100, 256));
    }

    @Test
    public void recentPhotosLimitsAndBeforeRounding() {
        assertEquals(1, LinkFsFrames.clampRecentPhotos(0));
        assertEquals(30, LinkFsFrames.clampRecentPhotos(30));
        assertEquals(LinkFsFrames.MAX_RECENT_PHOTOS, LinkFsFrames.clampRecentPhotos(1000));
        assertEquals(1, LinkFsFrames.beforeSeconds(1));
        assertEquals(1, LinkFsFrames.beforeSeconds(1000));
        assertEquals(2, LinkFsFrames.beforeSeconds(1001));
        assertEquals(1_700_000_000L, LinkFsFrames.beforeSeconds(1_699_999_999_500L));
    }
}
