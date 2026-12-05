package in.rodix.link;

import in.rodix.link.audio.LinkAudioMath;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.Test;

// Local JVM tests for the Audio Relay listener's arithmetic (LinkAudioMath). The wire constants
// and the reorder vector are the ones desktop's core/audio_sink.rs uses, so a change on either
// side that breaks agreement fails here.
public class LinkAudioMathTest {

    // ---- Frame layout ----

    @Test
    public void frameLayoutMatchesTheDesktopConstants() {
        // core/audio_sink.rs: SEQ_BYTES 4, TS_BYTES 6, NONCE_BYTES 12, TAG_BYTES 16, CODEC_OPUS 0x01,
        // OPUS_FRAME_MS 10, REORDER_WINDOW_MAX 8.
        assertEquals(4, LinkAudioMath.SEQ_BYTES);
        assertEquals(6, LinkAudioMath.TS_BYTES);
        assertEquals(12, LinkAudioMath.NONCE_BYTES);
        assertEquals(16, LinkAudioMath.TAG_BYTES);
        assertEquals(0x01, LinkAudioMath.CODEC_TAG_OPUS);
        assertEquals(10, LinkAudioMath.OPUS_FRAME_MS);
        assertEquals(8, LinkAudioMath.Reorder.WINDOW_MAX);
        assertEquals(10, LinkAudioMath.NONCE_OFFSET);
        assertEquals(22, LinkAudioMath.HEADER_BYTES);
        // decrypt_frame rejects anything shorter than header + nonce + tag.
        assertEquals(38, LinkAudioMath.MIN_FRAME_BYTES);
    }

    /** Builds a frame header exactly as send_audio_frame in core/audio_sink.rs does. */
    private static byte[] desktopFrame(int seq, long capturedAtMs, int payloadBytes) {
        ByteBuffer bb = ByteBuffer.allocate(LinkAudioMath.HEADER_BYTES + payloadBytes).order(ByteOrder.BIG_ENDIAN);
        bb.putInt(seq);
        bb.putShort((short) (capturedAtMs >>> 32));
        bb.putInt((int) capturedAtMs);
        for (int i = 0; i < LinkAudioMath.NONCE_BYTES; i++) bb.put((byte) (0xA0 + i));
        return bb.array();
    }

    @Test
    public void parsesSequenceAndCaptureTimeOfARealisticFrame() {
        long now = 1_764_000_000_123L; // a 2025 wall-clock time needs more than 32 bits
        byte[] frame = desktopFrame(1234, now, 40);
        assertEquals(1234, LinkAudioMath.frameSeq(frame));
        assertEquals(now, LinkAudioMath.frameCaptureMs(frame));
    }

    @Test
    public void captureTimeHalvesAreReadAsUnsigned() {
        // Both halves have their top bit set; a signed read would give a negative timestamp.
        long ts = 0xFFFF_FFFF_FFFFL;
        assertEquals(ts, LinkAudioMath.frameCaptureMs(desktopFrame(0, ts, 0)));
        long loHighBit = 0x0001_8000_0000L;
        assertEquals(loHighBit, LinkAudioMath.frameCaptureMs(desktopFrame(0, loHighBit, 0)));
    }

    @Test
    public void sequenceAboveTwoToThe31IsReadAsTheSameBitPattern() {
        // The desktop counts in u32; Java sees the same 32 bits as a negative int.
        byte[] frame = desktopFrame(0x8000_0001, 0, 0);
        assertEquals(0x8000_0001, LinkAudioMath.frameSeq(frame));
        assertTrue(LinkAudioMath.frameSeq(frame) < 0);
    }

    // ---- Reorder window ----

    private static final class Collect implements LinkAudioMath.Reorder.Sink {
        final List<Integer> seen = new ArrayList<>();

        @Override
        public void deliver(byte[] payload) {
            seen.add((int) payload[0]);
        }
    }

    private static byte[] p(int seq) {
        return new byte[] {(byte) seq};
    }

    @Test
    public void inOrderPacketsPassStraightThrough() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        Collect out = new Collect();
        for (int s = 100; s < 105; s++) r.accept(s, p(s), out);
        assertEquals(Arrays.asList(100, 101, 102, 103, 104), out.seen);
        assertEquals(105, r.nextExpected());
        assertEquals(0, r.heldCount());
    }

    @Test
    public void firstPacketBootstrapsWhateverItsSequence() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        Collect out = new Collect();
        r.accept(77, p(77), out);
        assertEquals(Arrays.asList(77), out.seen);
        assertEquals(78, r.nextExpected());
    }

    @Test
    public void aSwappedPairIsDeliveredInOrder() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        Collect out = new Collect();
        r.accept(1, p(1), out);
        r.accept(3, p(3), out);
        assertEquals(Arrays.asList(1), out.seen);
        assertEquals(1, r.heldCount());
        r.accept(2, p(2), out);
        assertEquals(Arrays.asList(1, 2, 3), out.seen);
        assertEquals(0, r.heldCount());
    }

    @Test
    public void staleAndDuplicatePacketsAreDropped() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        Collect out = new Collect();
        r.accept(10, p(10), out);
        r.accept(11, p(11), out);
        r.accept(10, p(10), out); // duplicate / replay
        r.accept(5, p(5), out);   // long gone
        assertEquals(Arrays.asList(10, 11), out.seen);
    }

    @Test
    public void aLostPacketIsSkippedOnlyWhenTheWindowOverflows() {
        // Same vector as a_skipped_gap_reports_how_many_packets_were_lost in core/audio_sink.rs.
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        Collect out = new Collect();
        r.accept(5, p(5), out);
        int window = LinkAudioMath.Reorder.WINDOW_MAX;
        for (int s = 8; s < 8 + window; s++) {
            r.accept(s, p(s), out);
        }
        assertEquals("a full window still waits for 6 and 7", Arrays.asList(5), out.seen);
        r.accept(8 + window, p(8 + window), out);
        assertEquals(1 + window + 1, out.seen.size());
        assertEquals(8, (int) out.seen.get(1));
        assertEquals(8 + window, (int) out.seen.get(out.seen.size() - 1));
        assertEquals(0, r.heldCount());
        // The skipped packets are now stale if they finally arrive.
        r.accept(6, p(6), out);
        assertEquals(1 + window + 1, out.seen.size());
    }

    @Test
    public void resetForgetsTheSequenceButClearHeldKeepsIt() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        Collect out = new Collect();
        r.accept(50, p(50), out);
        r.accept(52, p(52), out);
        r.clearHeld();
        assertEquals(0, r.heldCount());
        assertEquals(51, r.nextExpected());
        r.reset();
        assertEquals(-1, r.nextExpected());
        r.accept(3, p(3), out); // a new session may restart from a low number
        assertEquals(Arrays.asList(50, 3), out.seen);
    }

    // ---- Clock offset ----

    @Test
    public void symmetricProbeRecoversTheClockOffset() {
        // Host clock is 1000 ms ahead; 10 ms each way.
        long t1 = 50_000, t2 = t1 + 10 + 1000, t3 = t1 + 20;
        assertEquals(1000, LinkAudioMath.clockOffsetMs(t1, t2, t3));
        // Host behind: t2 = t1 + 10 - 1000.
        assertEquals(-1000, LinkAudioMath.clockOffsetMs(t1, t1 + 10 - 1000, t3));
    }

    @Test
    public void probeKeepsTheFastestRoundTripOnly() {
        LinkAudioMath.ClockOffset c = new LinkAudioMath.ClockOffset();
        assertFalse(c.known());
        assertEquals(40, c.onPong(1000, 1520, 1040)); // offset (520 + 480) / 2 = 500
        assertEquals(500, c.offsetMs());
        assertTrue(c.known());
        assertEquals(-1, c.onPong(2000, 2700, 2050)); // slower: ignored
        assertEquals(-1, c.onPong(3000, 3700, 3040)); // equal RTT: ignored too
        assertEquals(500, c.offsetMs());
        assertEquals(10, c.onPong(4000, 4305, 4010)); // faster: replaces it
        assertEquals(300, c.offsetMs());
    }

    @Test
    public void nonsenseProbesAreIgnored() {
        LinkAudioMath.ClockOffset c = new LinkAudioMath.ClockOffset();
        assertEquals(-1, c.onPong(0, 100, 50));        // host did not echo t1
        assertEquals(-1, c.onPong(100, 0, 150));       // no host stamp
        assertEquals(-1, c.onPong(1000, 1000, 900));   // reply before the ping
        assertEquals(-1, c.onPong(1000, 1000, 1000 + LinkAudioMath.ClockOffset.MAX_PROBE_RTT_MS + 1));
        assertEquals(LinkAudioMath.ClockOffset.MAX_PROBE_RTT_MS,
            c.onPong(1000, 1000, 1000 + LinkAudioMath.ClockOffset.MAX_PROBE_RTT_MS));
        assertTrue(c.known());
    }

    @Test
    public void resyncFiresOncePerIntervalAndLetsASlowerProbeReplaceTheOld() {
        LinkAudioMath.ClockOffset c = new LinkAudioMath.ClockOffset();
        long interval = LinkAudioMath.ClockOffset.RESYNC_INTERVAL_MS;
        assertTrue(c.resyncDue(interval + 1));
        assertFalse(c.resyncDue(interval + 2));
        assertFalse(c.resyncDue(2 * interval + 1)); // exactly one interval later is not yet "more than"
        c.onPong(1000, 1000, 1005); // rtt 5
        assertEquals(-1, c.onPong(2000, 2000, 2050));
        assertTrue(c.resyncDue(2 * interval + 2));
        assertEquals(50, c.onPong(3000, 3100, 3050)); // accepted after the reset
    }

    // ---- Drift and latency ----

    @Test
    public void driftWaitsForAFullBaselineBeforeTracking() {
        LinkAudioMath.Drift d = new LinkAudioMath.Drift();
        int n = LinkAudioMath.Drift.BASELINE_SAMPLES;
        for (int i = 0; i < n - 1; i++) {
            assertEquals(LinkAudioMath.Drift.COLLECTING, d.add(i % 2 == 0 ? 100 : 110));
        }
        assertEquals(LinkAudioMath.Drift.BASELINE_READY, d.add(110));
        assertEquals(105, d.baselineOffsetMs()); // integer mean of alternating 100/110
        assertEquals(0.0, d.driftMs(), 0.0);
        assertEquals(LinkAudioMath.Drift.TRACKING, d.add(205));
        // EMA_ALPHA of a 100 ms jump.
        assertEquals(100 * LinkAudioMath.Drift.EMA_ALPHA, d.driftMs(), 1e-9);
        d.reset();
        assertEquals(LinkAudioMath.Drift.COLLECTING, d.add(0));
    }

    @Test
    public void playbackRateCorrectionIsProportionalThenClamped() {
        assertEquals(48_000, LinkAudioMath.correctedPlaybackRate(48_000, 0));
        // 15 ms of drift over 30 s is 0.05%: 24 Hz faster at 48 kHz.
        assertEquals(48_024, LinkAudioMath.correctedPlaybackRate(48_000, 15));
        assertEquals(47_976, LinkAudioMath.correctedPlaybackRate(48_000, -15));
        // Anything past 0.2% is held at 0.2% so the pitch change stays inaudible.
        assertEquals(48_096, LinkAudioMath.correctedPlaybackRate(48_000, 10_000));
        assertEquals(47_904, LinkAudioMath.correctedPlaybackRate(48_000, -10_000));
    }

    @Test
    public void reportedLatencyAddsTheOffsetOnlyWhenKnown() {
        assertEquals(1030, LinkAudioMath.reportedLatencyMs(1030.4, -1000, false));
        assertEquals(30, LinkAudioMath.reportedLatencyMs(1030.4, -1000, true));
        assertEquals(31, LinkAudioMath.reportedLatencyMs(1030.5, -1000, true));
    }

    // ---- Buffer sizing ----

    @Test
    public void adaptiveBufferShrinksWhenCleanAndGrowsWithAFloorAfterAnUnderrun() {
        LinkAudioMath.AdaptiveBuffer b = new LinkAudioMath.AdaptiveBuffer();
        long iv = LinkAudioMath.AdaptiveBuffer.INTERVAL_MS;
        assertEquals(LinkAudioMath.AdaptiveBuffer.INITIAL, b.onTick(0, 0));
        assertEquals(28, b.currentMs());
        assertEquals(LinkAudioMath.AdaptiveBuffer.NONE, b.onTick(0, iv - 1)); // too soon
        assertEquals(LinkAudioMath.AdaptiveBuffer.SHRANK, b.onTick(0, iv));
        assertEquals(26, b.currentMs());
        // An underrun reacts on the very next tick, without waiting out the interval.
        assertEquals(LinkAudioMath.AdaptiveBuffer.GREW, b.onTick(1, iv + 1));
        assertEquals(30, b.currentMs());
        assertEquals(28, b.floorMs());
        assertEquals(LinkAudioMath.AdaptiveBuffer.SHRANK, b.onTick(1, 2 * iv + 1));
        assertEquals(28, b.currentMs());
        // At the floor: a clean interval no longer shrinks.
        assertEquals(LinkAudioMath.AdaptiveBuffer.NONE, b.onTick(1, 3 * iv + 1));
        assertEquals(28, b.currentMs());
    }

    @Test
    public void adaptiveBufferNeverExceedsTheCeilingOrDropsBelowTheMinimum() {
        LinkAudioMath.AdaptiveBuffer b = new LinkAudioMath.AdaptiveBuffer();
        b.onTick(0, 0);
        for (int u = 1; u <= 50; u++) b.onTick(u, u);
        assertEquals(LinkAudioMath.AdaptiveBuffer.CEILING_MS, b.currentMs());
        assertEquals(LinkAudioMath.AdaptiveBuffer.CEILING_MS, b.floorMs());

        b.reset();
        b.onTick(0, 0);
        for (int i = 1; i <= 20; i++) b.onTick(0, i * LinkAudioMath.AdaptiveBuffer.INTERVAL_MS);
        assertEquals(LinkAudioMath.AdaptiveBuffer.ABSOLUTE_MIN_MS, b.currentMs());
        // Above one Opus frame, below which underruns are guaranteed.
        assertTrue(LinkAudioMath.AdaptiveBuffer.ABSOLUTE_MIN_MS > LinkAudioMath.OPUS_FRAME_MS);
    }

    @Test
    public void halRoundingIsTrackedSoTheNextStepStartsFromTheRealDepth() {
        LinkAudioMath.AdaptiveBuffer b = new LinkAudioMath.AdaptiveBuffer();
        b.onTick(0, 0);
        b.onApplied(LinkAudioMath.framesToMs(1536, 48_000)); // HAL gave 32 ms instead of 28
        assertEquals(32, b.currentMs());
        b.onTick(0, LinkAudioMath.AdaptiveBuffer.INTERVAL_MS);
        assertEquals(30, b.currentMs());
    }

    @Test
    public void frameAndMillisecondConversionsTruncateWithoutOverflow() {
        assertEquals(1344, LinkAudioMath.msToFrames(28, 48_000));
        assertEquals(1234, LinkAudioMath.msToFrames(28, 44_100)); // 1234.8 truncated
        assertEquals(27, LinkAudioMath.framesToMs(1234, 44_100));
        // Large values must go through long arithmetic.
        assertEquals(44_739_000, LinkAudioMath.msToFrames(1_000_000, 44_739));
        assertFalse(LinkAudioMath.isPcmFormatKnown(0, 2, 16));
        assertFalse(LinkAudioMath.isPcmFormatKnown(48_000, 0, 16));
        assertFalse(LinkAudioMath.isPcmFormatKnown(48_000, 2, 4)); // under a byte per sample
        assertTrue(LinkAudioMath.isPcmFormatKnown(48_000, 1, 16));
    }

    @Test
    public void lowLatencyAllocationIsWholeNativePeriodsCoveringTheTarget() {
        // 48 kHz stereo 16-bit, 192-frame periods (768 bytes), 60 ms target = 11520 bytes = 15 periods.
        assertEquals(15, LinkAudioMath.lowLatencyPeriods(48_000, 4, 192, 60));
        assertEquals(11_520, LinkAudioMath.lowLatencyBufferBytes(48_000, 4, 192, 60));
        // 240-frame periods do not divide 60 ms evenly at 44.1 kHz: round up, never down.
        int bytes = LinkAudioMath.lowLatencyBufferBytes(44_100, 4, 240, 60);
        assertEquals(0, bytes % (240 * 4));
        assertTrue(bytes >= 44_100 * 4 * 60 / 1000);
        // A period longer than the target still allocates one period.
        assertEquals(1, LinkAudioMath.lowLatencyPeriods(48_000, 4, 4096, 60));
    }

    // ---- Crossfade ----

    private static byte[] pcm(int frames, int channels, short value) {
        ByteBuffer bb = ByteBuffer.allocate(frames * channels * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < frames * channels; i++) bb.putShort(value);
        return bb.array();
    }

    private static short sampleAt(byte[] pcm, int index) {
        return ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).getShort(index * 2);
    }

    @Test
    public void crossfadeBlendsOnlyTheTailTowardsTheSkippedChunk() {
        int rate = 48_000, ch = 2, frames = 480;
        byte[] current = pcm(frames, ch, (short) 0);
        byte[] skipped = pcm(frames, ch, (short) 10_000);
        byte[] out = LinkAudioMath.skipWithCrossfade(current, skipped, ch, rate);
        int fadeFrames = rate * LinkAudioMath.CROSSFADE_MS / 1000; // 144
        int fadeStartSample = (frames - fadeFrames) * ch;
        assertEquals(0, sampleAt(out, fadeStartSample - 1)); // untouched before the fade
        // Weights run 1/(n+1) .. n/(n+1), per frame, both channels alike, rising monotonically.
        assertEquals(Math.round(10_000.0 / (fadeFrames + 1)), sampleAt(out, fadeStartSample));
        assertEquals(sampleAt(out, fadeStartSample), sampleAt(out, fadeStartSample + 1));
        assertEquals(Math.round(10_000.0 * fadeFrames / (fadeFrames + 1)), sampleAt(out, frames * ch - 1));
        assertTrue(sampleAt(out, fadeStartSample + 2) > sampleAt(out, fadeStartSample));
        // The input is not modified in place.
        assertEquals(0, sampleAt(current, frames * ch - 1));
    }

    @Test
    public void crossfadeLeavesTooShortChunksAlone() {
        byte[] current = pcm(10, 2, (short) 5);
        byte[] skipped = pcm(480, 2, (short) 9);
        assertSame(current, LinkAudioMath.skipWithCrossfade(current, skipped, 2, 48_000));
        assertSame(skipped, LinkAudioMath.skipWithCrossfade(skipped, current, 2, 48_000));
    }

    @Test
    public void crossfadeStaysWithinSixteenBitRange() {
        byte[] current = pcm(480, 1, Short.MAX_VALUE);
        byte[] skipped = pcm(480, 1, Short.MAX_VALUE);
        byte[] out = LinkAudioMath.skipWithCrossfade(current, skipped, 1, 48_000);
        assertArrayEquals(current, out);
        byte[] low = LinkAudioMath.skipWithCrossfade(pcm(480, 1, Short.MIN_VALUE), pcm(480, 1, Short.MIN_VALUE), 1, 48_000);
        assertEquals(Short.MIN_VALUE, sampleAt(low, 479));
    }

    // ---- Sequence wrap (the desktop's u32 counter read into an int) ----

    private static byte[] seqPayload(int seq) {
        return java.nio.ByteBuffer.allocate(4).putInt(seq).array();
    }

    private static List<Integer> feed(LinkAudioMath.Reorder r, int... seqs) {
        List<Integer> out = new ArrayList<>();
        for (int s : seqs) r.accept(s, seqPayload(s), payload -> out.add(java.nio.ByteBuffer.wrap(payload).getInt()));
        return out;
    }

    @Test
    public void serialOrderHoldsAcrossBothWraps() {
        assertTrue(LinkAudioMath.Reorder.isBefore(Integer.MAX_VALUE, Integer.MIN_VALUE)); // 2^31 - 1 before 2^31
        assertTrue(LinkAudioMath.Reorder.isBefore(-1, 0));                                // 2^32 - 1 before 0
        assertFalse(LinkAudioMath.Reorder.isBefore(0, -1));
        assertFalse(LinkAudioMath.Reorder.isBefore(5, 5));
    }

    @Test
    public void playbackContinuesPastTheSignedWrap() {
        // Before, every packet after 0x7FFFFFFF compared as "stale" and was dropped: silence.
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        int a = Integer.MAX_VALUE - 1;
        assertEquals(Arrays.asList(a, a + 1, a + 2, a + 3), feed(r, a, a + 1, a + 2, a + 3));
    }

    @Test
    public void playbackContinuesPastTheUnsignedWrapEvenWhenReordered() {
        // -1 was also the "not started" marker; now it is an ordinary sequence number.
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        assertEquals(Arrays.asList(-2, -1, 0, 1), feed(r, -2, 0, -1, 1));
        assertEquals(2, r.nextExpected());
    }

    @Test
    public void packetsFromBeforeTheWrapAreStaleAfterIt() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        assertEquals(Arrays.asList(-1, 0, 1), feed(r, -1, 0, 1, -1, 0));
    }

    @Test
    public void windowOverflowSkipsToTheNearestHeldPacketAcrossTheWrap() {
        LinkAudioMath.Reorder r = new LinkAudioMath.Reorder();
        int start = Integer.MAX_VALUE - 3;
        feed(r, start);                                 // next expected: MAX - 2, which is lost
        int window = LinkAudioMath.Reorder.WINDOW_MAX;
        int[] early = new int[window + 1];
        for (int i = 0; i <= window; i++) early[i] = start + 2 + i; // MAX - 1, MAX, MIN, MIN + 1, ...
        List<Integer> out = feed(r, early);
        // A numerically sorted map would pick MIN (the most negative) and drop MAX - 1 and MAX as stale.
        assertEquals(Integer.valueOf(Integer.MAX_VALUE - 1), out.get(0));
        assertEquals(window + 1, out.size());
    }
}
