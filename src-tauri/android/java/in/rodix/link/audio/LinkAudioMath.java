package in.rodix.link.audio;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

// The arithmetic behind the Audio Relay listener (LinkAudioSinkClient): UDP frame layout, sequence
// reordering, clock-offset and drift estimation, and adaptive buffer sizing. It is kept free of
// Android types so JVM unit tests can pin it to the numbers desktop's core/audio_sink.rs uses; the
// Android classes only feed it timestamps and apply what it decides.
//
// None of these classes lock: each is owned by the same threads that owned the equivalent fields
// before they were split out of LinkAudioSinkClient, and keeps their volatile/plain visibility.
public final class LinkAudioMath {
    private LinkAudioMath() {}

    // ---- Wire layout (must match core/audio_sink.rs) ----

    public static final byte CODEC_TAG_OPUS = 0x01;
    // Matches OPUS_FRAME_MS in desktop's core/audio_sink.rs and LinkAudioSinkServer. Only drives
    // LinkOpusDecoder's presentation-timestamp bookkeeping; nothing on the wire is parsed with it.
    public static final int OPUS_FRAME_MS = 10;
    public static final int SEQ_BYTES = 4;
    public static final int TS_BYTES = 6; // capture-time wall-clock ms, [hi:2][lo:4]
    public static final int NONCE_BYTES = 12;
    public static final int TAG_BYTES = 16; // AES-GCM tag
    public static final int NONCE_OFFSET = SEQ_BYTES + TS_BYTES;
    public static final int HEADER_BYTES = SEQ_BYTES + TS_BYTES + NONCE_BYTES;
    // Anything shorter cannot hold a header and a tag, so it is dropped before any crypto work.
    public static final int MIN_FRAME_BYTES = HEADER_BYTES + TAG_BYTES;
    public static final int MAX_PACKET_BYTES = 65507;

    /** Big-endian sequence number from the first SEQ_BYTES of a frame. */
    public static int frameSeq(byte[] frame) {
        return ByteBuffer.wrap(frame).getInt(0);
    }

    /** The 48-bit capture timestamp: [hi:2 unsigned][lo:4 unsigned], big-endian. */
    public static long frameCaptureMs(byte[] frame) {
        ByteBuffer bb = ByteBuffer.wrap(frame);
        long tsHi = (bb.getShort(SEQ_BYTES) & 0xFFFFL);
        long tsLo = (bb.getInt(SEQ_BYTES + 2) & 0xFFFFFFFFL);
        return (tsHi << 32) | tsLo;
    }

    // ---- Clock and rate ----

    /** NTP-style offset (host clock - local clock) from one probe: sent at t1 (local), stamped t2
     *  by the host, answered at t3 (local), assuming the path is symmetric. */
    public static long clockOffsetMs(long t1, long t2, long t3) {
        return ((t2 - t1) + (t2 - t3)) / 2;
    }

    // setPlaybackRate() resamples, so a large correction is an audible pitch change, heard as
    // wow/flutter because the loop adjusts continuously. Crystal drift between devices is around
    // 50-100 ppm, so 0.2% leaves ample headroom while staying inaudible.
    public static final double MAX_RATE_CORRECTION = 0.002;
    // Accumulated drift is nulled over this many seconds. A faster gain overshoots and hunts
    // instead of settling.
    public static final double DRIFT_CORRECTION_SECONDS = 30.0;

    /** The playback rate that cancels `driftMs` over DRIFT_CORRECTION_SECONDS. Positive drift means
     *  playback is falling behind, so it plays faster; negative, slower. */
    public static int correctedPlaybackRate(int sampleRate, double driftMs) {
        double correction = driftMs / (DRIFT_CORRECTION_SECONDS * 1000.0);
        correction = Math.max(-MAX_RATE_CORRECTION, Math.min(MAX_RATE_CORRECTION, correction));
        return (int) Math.round(sampleRate * (1.0 + correction));
    }

    /** Latency shown to the user. clockOffsetMs is (host clock - local clock) and smoothedOffsetMs
     *  is (local arrival - host capture), so in the host's timebase
     *      latency = (arrival_local + offset) - capture_host = smoothedOffsetMs + clockOffsetMs
     *  Without a known offset the raw figure is reported (and flagged as unsynced by the caller). */
    public static long reportedLatencyMs(double smoothedOffsetMs, long clockOffsetMs, boolean clockOffsetKnown) {
        return clockOffsetKnown
            ? Math.round(smoothedOffsetMs + clockOffsetMs)
            : Math.round(smoothedOffsetMs);
    }

    // ---- Buffer sizing ----

    public static int msToFrames(int ms, int sampleRate) {
        return (int) ((long) ms * sampleRate / 1000);
    }

    public static int framesToMs(int frames, int sampleRate) {
        return (int) (frames * 1000L / sampleRate);
    }

    /** Whether a "format" message has given a usable PCM layout; before that, buffer depth is
     *  reported as 0 rather than divided by a zero rate. */
    public static boolean isPcmFormatKnown(int sampleRate, int channels, int bitsPerSample) {
        return sampleRate > 0 && channels * (bitsPerSample / 8) > 0;
    }

    /** A low-latency track allocation of about `targetMs`, rounded up to whole native periods
     *  (some low-latency HALs reject other sizes), and never less than one period. */
    public static int lowLatencyBufferBytes(int sampleRate, int bytesPerFrame, int nativeFramesPerPeriod, int targetMs) {
        return nativeFramesPerPeriod * bytesPerFrame * lowLatencyPeriods(sampleRate, bytesPerFrame, nativeFramesPerPeriod, targetMs);
    }

    /** How many native periods lowLatencyBufferBytes allocates. */
    public static int lowLatencyPeriods(int sampleRate, int bytesPerFrame, int nativeFramesPerPeriod, int targetMs) {
        int singlePeriodBytes = nativeFramesPerPeriod * bytesPerFrame;
        int targetBytes = (int) (sampleRate * bytesPerFrame * (targetMs / 1000.0));
        return Math.max(1, (int) Math.ceil((double) targetBytes / singlePeriodBytes));
    }

    // ---- Backlog skip ----

    public static final int CROSSFADE_MS = 3;

    /** Plays `current` in place of `current` followed by `skipped` (16-bit little-endian PCM): its
     *  ending is blended into the end of `skipped`, so what comes next carries on from there
     *  without a click. Chunks too short to fade are returned unchanged. */
    public static byte[] skipWithCrossfade(byte[] current, byte[] skipped, int channels, int sampleRate) {
        int frameBytes = Math.max(1, channels) * 2;
        int fadeFrames = Math.max(1, sampleRate * CROSSFADE_MS / 1000);
        int fadeBytes = fadeFrames * frameBytes;
        if (current.length < fadeBytes || skipped.length < fadeBytes) return current;

        byte[] out = current.clone();
        ByteBuffer a = ByteBuffer.wrap(current).order(ByteOrder.LITTLE_ENDIAN);
        ByteBuffer b = ByteBuffer.wrap(skipped).order(ByteOrder.LITTLE_ENDIAN);
        ByteBuffer o = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN);
        int aStart = current.length - fadeBytes;
        int bStart = skipped.length - fadeBytes;
        int samples = fadeBytes / 2;
        int perFrame = fadeBytes / fadeFrames / 2;
        for (int i = 0; i < samples; i++) {
            double w = (double) (i / perFrame + 1) / (fadeFrames + 1);
            double mixed = a.getShort(aStart + i * 2) * (1.0 - w) + b.getShort(bStart + i * 2) * w;
            o.putShort(aStart + i * 2, (short) Math.max(Short.MIN_VALUE, Math.min(Short.MAX_VALUE, Math.round(mixed))));
        }
        return out;
    }

    // ---- Stateful pieces ----

    /** Delivers packets in sequence order, holding early arrivals. Used only from the UDP receive
     *  thread (reset/clear happen while that thread is not running), so it needs no locking. */
    public static final class Reorder {
        public interface Sink {
            void deliver(byte[] payload);
        }

        // The host sends each capture chunk as a back-to-back burst of MTU-sized sub-packets, which
        // Wi-Fi can reorder even on a healthy LAN. Dropping anything out of order would sound like
        // loss, so up to this many early packets are held until the gap fills; a sequence number is
        // skipped only when the window overflows. Same value as REORDER_WINDOW_MAX in core/audio_sink.rs.
        public static final int WINDOW_MAX = 8;

        // The wire field is the desktop's u32 counter read into an int, so it wraps (to negative, then
        // through zero) after 2^31 and 2^32 packets. Order is decided with serial-number arithmetic
        // (RFC 1982): a is after b when (a - b), wrapped to 32 bits, is positive. No value is reserved
        // as "not started", and held packets are not kept in a numerically sorted map, because
        // numeric order breaks at the wrap.
        private boolean started;
        private int nextExpectedSeq;
        private final java.util.HashMap<Integer, byte[]> held = new java.util.HashMap<>(); // seq -> decrypted payload

        public void reset() {
            started = false;
            held.clear();
        }

        /** Drops held packets but keeps the expected sequence, as session teardown always did. */
        public void clearHeld() {
            held.clear();
        }

        /** The next sequence to play, or -1 before the first packet (for tests and logs only). */
        public int nextExpected() {
            return started ? nextExpectedSeq : -1;
        }

        public int heldCount() {
            return held.size();
        }

        public void accept(int seq, byte[] payload, Sink sink) {
            if (!started) {
                started = true;
                nextExpectedSeq = seq;
            } else if (isBefore(seq, nextExpectedSeq)) {
                return; // stale — already played, a duplicate, or a replayed/spoofed packet
            }

            if (seq == nextExpectedSeq) {
                sink.deliver(payload);
                nextExpectedSeq++;
                drain(sink);
                return;
            }

            // Early packet: hold it in case the gap is reordering. If the window overflows, treat
            // the gap as lost and skip ahead.
            held.put(seq, payload);
            if (held.size() > WINDOW_MAX) {
                nextExpectedSeq = earliestHeld();
                drain(sink);
            }
        }

        /** Serial-number order: whether a comes before b, across the 32-bit wrap. */
        public static boolean isBefore(int a, int b) {
            return a - b < 0;
        }

        /** The held packet nearest after nextExpectedSeq (at most WINDOW_MAX + 1 to scan). */
        private int earliestHeld() {
            int best = 0;
            boolean found = false;
            for (int s : held.keySet()) {
                if (!found || isBefore(s, best)) {
                    best = s;
                    found = true;
                }
            }
            return best;
        }

        private void drain(Sink sink) {
            byte[] next = held.remove(nextExpectedSeq);
            while (next != null) {
                sink.deliver(next);
                nextExpectedSeq++;
                next = held.remove(nextExpectedSeq);
            }
        }
    }

    /** Clock-drift tracking. playOffset = arrivalMs (local clock) - captureMs (host clock). A
     *  constant playOffset is just transport and buffer latency; only its change over time is
     *  corrected. An EMA of playOffset is compared with a baseline averaged over the first
     *  BASELINE_SAMPLES packets. Updated on the UDP receive thread; reset before it starts. */
    public static final class Drift {
        public static final int BASELINE_SAMPLES = 50; // ~1s of audio at 10ms Opus cadence
        public static final double EMA_ALPHA = 0.02;   // slow smoothing — reacts in ~50 frames

        public static final int COLLECTING = 0;
        public static final int BASELINE_READY = 1;
        public static final int TRACKING = 2;

        private long baselineOffsetMs = Long.MIN_VALUE;  // set once, from the first ~1s of measurements
        private double smoothedOffsetMs = 0;             // EMA of playOffset
        private int baselineSampleCount = 0;
        private long baselineAccumMs = 0;

        public void reset() {
            baselineOffsetMs = Long.MIN_VALUE;
            smoothedOffsetMs = 0;
            baselineSampleCount = 0;
            baselineAccumMs = 0;
        }

        /** Adds one measurement. Only TRACKING results should drive a rate change. */
        public int add(long offsetMs) {
            if (baselineOffsetMs == Long.MIN_VALUE) {
                baselineAccumMs += offsetMs;
                baselineSampleCount++;
                if (baselineSampleCount >= BASELINE_SAMPLES) {
                    baselineOffsetMs = baselineAccumMs / baselineSampleCount;
                    smoothedOffsetMs = baselineOffsetMs;
                    return BASELINE_READY;
                }
                return COLLECTING;
            }
            smoothedOffsetMs = EMA_ALPHA * offsetMs + (1.0 - EMA_ALPHA) * smoothedOffsetMs;
            return TRACKING;
        }

        public double driftMs() {
            return smoothedOffsetMs - baselineOffsetMs;
        }

        public double smoothedOffsetMs() {
            return smoothedOffsetMs;
        }

        public long baselineOffsetMs() {
            return baselineOffsetMs;
        }
    }

    /** Host-vs-local clock offset from clock-ping/clock-pong probes. The probe with the smallest
     *  round trip is kept, since queuing delay makes a probe asymmetric. Only the reported latency
     *  uses this; drift correction measures change over time, where a constant bias cancels out.
     *  The offset is written on the WebSocket thread and read on the UDP thread, hence volatile;
     *  bestRttMs and lastSyncMs stay plain exactly as before the split. */
    public static final class ClockOffset {
        public static final long MAX_PROBE_RTT_MS = 5000;
        // Re-probe periodically: the clocks keep drifting after admission, and with latency of a
        // few milliseconds a stale offset can push the reading below zero.
        public static final long RESYNC_INTERVAL_MS = 15000;

        private volatile long offsetMs = 0;
        private volatile boolean known = false;
        private long bestRttMs = Long.MAX_VALUE;
        private long lastSyncMs = 0;

        /** Returns the probe's round trip if it improved the estimate, or -1 if it was ignored. */
        public long onPong(long t1, long t2, long t3) {
            if (t1 <= 0 || t2 <= 0) return -1;
            long rtt = t3 - t1;
            if (rtt < 0 || rtt > MAX_PROBE_RTT_MS) return -1; // nonsense sample, ignore
            if (rtt >= bestRttMs) return -1; // keep only the least-delayed probe
            bestRttMs = rtt;
            offsetMs = clockOffsetMs(t1, t2, t3);
            known = true;
            return rtt;
        }

        /** True once per RESYNC_INTERVAL_MS; resetting the best RTT lets the new round of probes
         *  replace the old estimate. */
        public boolean resyncDue(long nowMs) {
            if (nowMs - lastSyncMs > RESYNC_INTERVAL_MS) {
                lastSyncMs = nowMs;
                bestRttMs = Long.MAX_VALUE;
                return true;
            }
            return false;
        }

        public long offsetMs() {
            return offsetMs;
        }

        public boolean known() {
            return known;
        }
    }

    /** Adaptive playback-buffer depth. The right depth depends on the device's scheduling and the
     *  link, so it is measured rather than fixed: playback starts at START_MS and shrinks a step
     *  after each clean INTERVAL_MS. An underrun grows the buffer and raises a floor so the
     *  controller does not return to a depth that has already failed on this device. Ticked from
     *  the UDP receive thread; reset when a new track starts. */
    public static final class AdaptiveBuffer {
        // Wi-Fi delivers in bursts with gaps of tens of milliseconds, so the ceiling (and the
        // allocation) leaves room to ride out a long gap; a clean link still settles far lower.
        public static final int CEILING_MS = 60;
        public static final int START_MS = 28;
        // Above one OPUS_FRAME_MS frame, below which underruns are guaranteed.
        public static final int ABSOLUTE_MIN_MS = 16;
        public static final int SHRINK_STEP_MS = 2;
        public static final int GROW_STEP_MS = 4;  // recover faster than it probes downward
        // Long enough for a marginal depth to show a glitch before the next shrink step.
        public static final long INTERVAL_MS = 5000;

        public static final int NONE = 0;
        public static final int INITIAL = 1;
        public static final int GREW = 2;
        public static final int SHRANK = 3;

        private int floorMs = ABSOLUTE_MIN_MS;
        private int currentMs = START_MS;
        private int lastUnderruns = -1;
        private long lastAdaptMs = 0;

        /** Re-learn the floor each session; conditions that forced a deeper buffer may have changed. */
        public void reset() {
            floorMs = ABSOLUTE_MIN_MS;
            currentMs = START_MS;
            lastUnderruns = -1;
            lastAdaptMs = 0;
        }

        /** One stats tick. Anything but NONE means currentMs() should be applied to the track. */
        public int onTick(int underruns, long nowMs) {
            if (lastUnderruns < 0) { // first tick — record the starting point, change nothing yet
                lastUnderruns = underruns;
                lastAdaptMs = nowMs;
                return INITIAL;
            }
            // Grow on the next stats tick after an underrun to limit audible glitches; shrink only
            // after a clean INTERVAL_MS.
            boolean glitched = underruns > lastUnderruns;
            if (!glitched && nowMs - lastAdaptMs < INTERVAL_MS) return NONE;
            lastUnderruns = underruns;
            lastAdaptMs = nowMs;

            if (glitched) {
                // Raise the floor above the failed depth so the controller does not oscillate back
                // into it.
                floorMs = Math.min(CEILING_MS, currentMs + SHRINK_STEP_MS);
                currentMs = Math.min(CEILING_MS, currentMs + GROW_STEP_MS);
                return GREW;
            } else if (currentMs - SHRINK_STEP_MS >= floorMs) {
                currentMs -= SHRINK_STEP_MS;
                return SHRANK;
            }
            return NONE;
        }

        /** The HAL may round to its own period; track the applied size so the next step starts
         *  from the real depth. */
        public void onApplied(int appliedMs) {
            currentMs = appliedMs;
        }

        public int currentMs() {
            return currentMs;
        }

        public int floorMs() {
            return floorMs;
        }
    }
}
