package in.rodix.link;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;

// The file server's binary framing and request limits, without Android or org.json types so the JVM
// tests can pin them. The layout (int header length, UTF-8 JSON header, payload) is shared with
// core/fs_server.rs and core/fs_client.rs; changing it here breaks the PC side.
final class LinkFsFrames {
    private LinkFsFrames() {}

    static final int MAX_RECENT_PHOTOS = 60;

    /** Why a binary request was dropped; the message goes to the log only (no id to reply to yet). */
    static final class MalformedFrame extends Exception {
        MalformedFrame(String message) {
            super(message);
        }
    }

    /**
     * Reads the JSON header off the front of a binary request and leaves `frame` positioned at the
     * payload. A frame whose header length does not fit is refused before anything is allocated
     * for it, so a hostile length cannot make the server reserve memory.
     */
    static String readHeader(ByteBuffer frame) throws MalformedFrame {
        if (frame.remaining() < 4) {
            throw new MalformedFrame("too small");
        }
        int headerLen = frame.getInt();
        if (headerLen < 0 || headerLen > frame.remaining()) {
            throw new MalformedFrame("invalid header length. headerLen=" + headerLen + ", remaining=" + frame.remaining());
        }
        byte[] headerBytes = new byte[headerLen];
        frame.get(headerBytes);
        return new String(headerBytes, StandardCharsets.UTF_8);
    }

    /** A binary reply ready to send: flipped, so its position is 0 and its limit the frame size. */
    static ByteBuffer binaryFrame(byte[] headerBytes, byte[] data) {
        ByteBuffer buffer = ByteBuffer.allocate(4 + headerBytes.length + data.length);
        buffer.putInt(headerBytes.length);
        buffer.put(headerBytes);
        buffer.put(data);
        buffer.flip();
        return buffer;
    }

    /**
     * The [start, end) slice of a sorted folder listing for one readdir page. `limit` 0 (or less)
     * means the rest of the folder; an offset past the end gives an empty page, not an error, so a
     * listing that shrank between pages simply ends.
     */
    static int[] pageWindow(int count, int offset, int limit) {
        int start = Math.max(0, Math.min(offset, count));
        int end = limit <= 0 ? count : (int) Math.min((long) start + limit, count);
        return new int[]{start, end};
    }

    /** Bytes a read actually returns: never past the end of the file, never negative. */
    static int readLength(long fileLen, long offset, int length) {
        return (int) Math.max(0, Math.min(length, fileLen - offset));
    }

    /** Longest thumbnail side the server will make; the upper bound caps the decode memory. */
    static int clampThumbSide(int maxSide) {
        return Math.max(64, Math.min(maxSide, 4096));
    }

    static int clampJpegQuality(int quality) {
        return Math.max(30, Math.min(quality, 95));
    }

    /**
     * Power-of-two decode subsampling: the largest that still leaves the longest side at least
     * `side`, so the decoder never builds a full-size bitmap just to shrink it.
     */
    static int sampleSize(int width, int height, int side) {
        int sample = 1;
        while (Math.max(width, height) / (sample * 2) >= side) sample *= 2;
        return sample;
    }

    static int clampRecentPhotos(int limit) {
        return Math.max(1, Math.min(limit, MAX_RECENT_PHOTOS));
    }

    /**
     * The media database stores whole seconds, the client sends milliseconds; rounding up keeps a
     * photo from the same second as `before` in the query, and the exact millisecond check drops it.
     */
    static long beforeSeconds(long beforeMs) {
        return (beforeMs + 999) / 1000;
    }
}
