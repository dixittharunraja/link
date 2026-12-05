package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.audio.LinkAudioMath;

// The AudioTrack side of the Audio Relay listener, split out of LinkAudioSinkClient so the control
// socket and the UDP receiver do not also carry track construction fallbacks, the writer thread and
// buffer sizing. Owns the track and every write to it; the decisions it applies (rate, depth,
// crossfade) come from LinkAudioMath.

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.util.Log;

final class LinkAudioSinkPlayback {
    private static final String TAG = "LinkAudioSinkClient";

    private final Context context;
    private final LinkAudioSinkClient.Listener listener;
    // Plain fields, as they were on LinkAudioSinkClient: the format is set on the WebSocket thread
    // before the track starts, and the track is read by the UDP and writer threads afterwards.
    private AudioTrack audioTrack;
    private int sampleRate;
    private int channels;
    private int bitsPerSample;

    // AudioTrack cannot be resized after construction, so this caps the usable part of the
    // allocated buffer with setBufferSizeInFrames.
    private final LinkAudioMath.AdaptiveBuffer adaptive = new LinkAudioMath.AdaptiveBuffer();

    // Decoded PCM waiting for the writer thread. Bounded so a slow writer cannot build up hidden
    // latency: at a 10 ms Opus cadence this holds about 160 ms, enough for a scheduling hiccup.
    private static final int PLAYBACK_QUEUE_CAPACITY = 16;
    private final java.util.concurrent.BlockingQueue<byte[]> playbackQueue =
        new java.util.concurrent.ArrayBlockingQueue<>(PLAYBACK_QUEUE_CAPACITY);
    private volatile boolean playbackWriterRunning = false;
    private LinkExecutors.Loop playbackWriterThread;
    private volatile int droppedChunks = 0;

    // --- Backlog control ---
    // Audio arrives exactly as fast as it plays, so anything that queues up behind the track (a
    // Wi-Fi burst after a gap, a slow moment on this phone) would otherwise stay as extra delay for
    // the rest of the session. When the queue has not been empty once in a whole window, one chunk
    // is skipped, blended over LinkAudioMath.CROSSFADE_MS so the cut cannot be heard. Delay
    // therefore returns to the track's own (adaptive) buffer within a few seconds of any hiccup.
    private static final long BACKLOG_WINDOW_MS = 250;
    private volatile int skippedForLatency = 0;
    // The last rate given to setPlaybackRate, so it is only called when the correction changes.
    private int appliedPlaybackRate = -1;

    LinkAudioSinkPlayback(Context context, LinkAudioSinkClient.Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    void setFormat(int sampleRate, int channels, int bitsPerSample) {
        this.sampleRate = sampleRate;
        this.channels = channels;
        this.bitsPerSample = bitsPerSample;
    }

    int sampleRate() {
        return sampleRate;
    }

    int channels() {
        return channels;
    }

    int bitsPerSample() {
        return bitsPerSample;
    }

    AudioTrack track() {
        return audioTrack;
    }

    int droppedChunks() {
        return droppedChunks;
    }

    void applyVolume(float volume) {
        AudioTrack track = audioTrack;
        if (track != null) {
            LinkQuiet.bestEffort(() -> track.setVolume(volume));
        }
    }

    /** Applies a drift-corrected rate, only while playing and only when it changed. */
    void applyPlaybackRate(AudioTrack track, int correctedRate) {
        if (track != null && track.getPlayState() == AudioTrack.PLAYSTATE_PLAYING && correctedRate != appliedPlaybackRate) {
            try {
                track.setPlaybackRate(correctedRate);
                appliedPlaybackRate = correctedRate;
            } catch (Exception e) {
                Log.w(TAG, "setPlaybackRate failed: " + e.getMessage());
            }
        }
    }

    /** Converges the usable buffer depth on the shallowest value this device sustains. Runs on the
     *  UDP receive thread from the stats tick; setBufferSizeInFrames is cheap and does not block. */
    void adaptBuffer(AudioTrack track, int underruns) {
        if (track == null || sampleRate <= 0) return;
        int step = adaptive.onTick(underruns, System.currentTimeMillis());
        if (step == LinkAudioMath.AdaptiveBuffer.NONE) return;
        if (step == LinkAudioMath.AdaptiveBuffer.GREW) {
            Log.i(TAG, "Buffer: underrun at depth, growing to " + adaptive.currentMs() + "ms (floor now " + adaptive.floorMs() + "ms)");
        } else if (step == LinkAudioMath.AdaptiveBuffer.SHRANK) {
            Log.i(TAG, "Buffer: clean, shrinking to " + adaptive.currentMs() + "ms");
        }
        applyBufferMs(track, adaptive.currentMs());
    }

    private void applyBufferMs(AudioTrack track, int ms) {
        try {
            int frames = LinkAudioMath.msToFrames(ms, sampleRate);
            int applied = track.setBufferSizeInFrames(frames);
            if (applied > 0) {
                adaptive.onApplied(LinkAudioMath.framesToMs(applied, sampleRate));
            }
        } catch (Exception e) {
            Log.w(TAG, "setBufferSizeInFrames failed: " + e.getMessage());
        }
    }

    void start() {
        stop();
        int channelConfig = channels == 1 ? AudioFormat.CHANNEL_OUT_MONO : AudioFormat.CHANNEL_OUT_STEREO;
        // Opus always decodes to 16-bit integers.
        int encoding = AudioFormat.ENCODING_PCM_16BIT;

        int minBufferSize = AudioTrack.getMinBufferSize(sampleRate, channelConfig, encoding);
        if (minBufferSize <= 0) {
            listener.onError("Unsupported audio format for this device: " + sampleRate + "Hz/" + channels + "ch/" + bitsPerSample + "bit");
            return;
        }

        // In low-latency mode Builder.build() can throw ("Invalid audio buffer size") on a size the
        // HAL dislikes, so each attempt is isolated and falls through to the next:
        //   1. Low-latency, sized in multiples of the native fast-mixer period (only when the
        //      native output rate matches the stream rate).
        //   2. Low-latency with getMinBufferSize(), which some devices accept.
        //   3. Normal mode with some jitter headroom: the universal fallback.
        Integer nativeBufferSize = nativeLowLatencyBufferSizeBytes();
        if (nativeBufferSize != null) {
            audioTrack = tryBuildAudioTrack(channelConfig, encoding, nativeBufferSize, true);
        }
        if (audioTrack == null) {
            audioTrack = tryBuildAudioTrack(channelConfig, encoding, minBufferSize, true);
        }
        if (audioTrack == null) {
            int normalBufferSize = (int) (minBufferSize * 1.2);
            audioTrack = tryBuildAudioTrack(channelConfig, encoding, normalBufferSize, false);
        }

        if (audioTrack == null) {
            listener.onError("AudioTrack failed to initialize for " + sampleRate + "Hz/" + channels + "ch/" + bitsPerSample + "bit");
            return;
        }

        adaptive.reset();
        droppedChunks = 0;

        try {
            audioTrack.play();
            startPlaybackWriter();
            Log.i(TAG, "Playback started: " + sampleRate + "Hz " + channels + "ch, playState=" + audioTrack.getPlayState());
        } catch (Exception e) {
            Log.e(TAG, "audioTrack.play() failed", e);
            listener.onError("Failed to start audio playback: " + e.getMessage());
        }
    }

    /** Buffer size in bytes for the low-latency path, as a whole number of native output periods
     *  (AudioManager.PROPERTY_OUTPUT_*). Returns null if the native rate differs from the stream
     *  rate, since low-latency mode needs them to match, or if the properties are unavailable. */
    private Integer nativeLowLatencyBufferSizeBytes() {
        try {
            android.media.AudioManager am = (android.media.AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return null;
            String nativeRateStr = am.getProperty(android.media.AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE);
            String nativeFramesStr = am.getProperty(android.media.AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER);
            if (nativeRateStr == null || nativeFramesStr == null) return null;

            int nativeRate = Integer.parseInt(nativeRateStr);
            int nativeFrames = Integer.parseInt(nativeFramesStr);
            if (nativeRate != sampleRate) {
                Log.i(TAG, "Native output rate (" + nativeRate + "Hz) doesn't match stream rate (" + sampleRate + "Hz) — skipping native-buffer low-latency attempt");
                return null;
            }

            int bytesPerFrame = channels * (bitsPerSample / 8);
            // A single native period (often ~3 ms) underruns between Wi-Fi bursts, so the track
            // is allocated at the adaptive ceiling, rounded up to whole periods. This is the
            // ceiling adaptBuffer() works within, not the running depth. It stays modest because
            // an oversized allocation can lose the low-latency fast path.
            int periods = LinkAudioMath.lowLatencyPeriods(sampleRate, bytesPerFrame, nativeFrames, LinkAudioMath.AdaptiveBuffer.CEILING_MS);
            int size = nativeFrames * bytesPerFrame * periods;
            Log.i(TAG, "Native low-latency buffer: " + periods + "x " + nativeFrames + "-frame periods = " + size + " bytes (~" + (size * 1000L / (sampleRate * bytesPerFrame)) + "ms)");
            return size;
        } catch (Exception e) {
            Log.w(TAG, "Could not read native audio properties: " + e.getMessage());
            return null;
        }
    }

    /** Returns an initialized AudioTrack, or null if the build threw or produced an uninitialized
     *  track, so the caller can try the next fallback. */
    private AudioTrack tryBuildAudioTrack(int channelConfig, int encoding, int bufferSize, boolean lowLatency) {
        String label = lowLatency ? "low-latency" : "normal";
        try {
            AudioTrack.Builder builder = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build())
                .setAudioFormat(new AudioFormat.Builder()
                    .setEncoding(encoding)
                    .setSampleRate(sampleRate)
                    .setChannelMask(channelConfig)
                    .build())
                .setBufferSizeInBytes(bufferSize)
                .setTransferMode(AudioTrack.MODE_STREAM);

            if (lowLatency) {
                builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY);
            }

            AudioTrack track = builder.build();
            if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                Log.w(TAG, label + " AudioTrack built but state=" + track.getState() + " — treating as failure");
                LinkQuiet.bestEffort(track::release);
                return null;
            }
            Log.i(TAG, label + " AudioTrack initialized OK, bufferSize=" + bufferSize);
            return track;
        } catch (Exception e) {
            Log.w(TAG, label + " AudioTrack build threw: " + e.getMessage());
            return null;
        }
    }

    /** Hands a decoded chunk to the playback writer thread without blocking. This runs on the
     *  decoder's callback thread, and a blocking AudioTrack.write here would stall decoding and,
     *  behind it, draining the socket, causing both queueing latency and underruns. */
    void play(byte[] pcm) {
        if (audioTrack == null) return;
        // Queue full: drop the oldest chunk so the backlog, and therefore latency, stays bounded.
        while (!playbackQueue.offer(pcm)) {
            if (playbackQueue.poll() == null) break;
            droppedChunks++;
        }
    }

    /** Owns every AudioTrack.write. Blocking here is harmless — nothing else waits on this thread. */
    private void startPlaybackWriter() {
        stopPlaybackWriter();
        playbackWriterRunning = true;
        playbackWriterThread = LinkExecutors.startLoop("link-audio-playback", () -> {
            Thread.currentThread().setPriority(Thread.MAX_PRIORITY);
            long windowStart = System.currentTimeMillis();
            int fewestQueued = Integer.MAX_VALUE;
            while (playbackWriterRunning) {
                byte[] pcm;
                try {
                    pcm = playbackQueue.poll(200, java.util.concurrent.TimeUnit.MILLISECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
                if (pcm == null) {
                    // Starved: there is no backlog to speak of.
                    fewestQueued = 0;
                    continue;
                }

                fewestQueued = Math.min(fewestQueued, playbackQueue.size());
                long now = System.currentTimeMillis();
                if (now - windowStart >= BACKLOG_WINDOW_MS) {
                    if (fewestQueued >= 1) {
                        byte[] skipped = playbackQueue.poll();
                        if (skipped != null) {
                            pcm = LinkAudioMath.skipWithCrossfade(pcm, skipped, channels, sampleRate);
                            skippedForLatency++;
                        }
                    }
                    windowStart = now;
                    fewestQueued = Integer.MAX_VALUE;
                }

                AudioTrack track = audioTrack;
                if (track == null) continue;
                try {
                    track.write(pcm, 0, pcm.length);
                } catch (Exception e) {
                    Log.e(TAG, "Error writing audio chunk", e);
                }
            }
        });
    }

    private void stopPlaybackWriter() {
        playbackWriterRunning = false;
        LinkExecutors.Loop t = playbackWriterThread;
        if (t != null) {
            t.interrupt();
            playbackWriterThread = null;
        }
        playbackQueue.clear();
    }

    void stop() {
        // Stop the writer first so it is not mid-write when the track is released.
        stopPlaybackWriter();
        if (audioTrack != null) {
            try {
                audioTrack.stop();
                audioTrack.release();
            } catch (Exception ignored) {
                // Kept as one block rather than LinkQuiet.stopAndRelease: that would also release
                // when stop() throws, which changes teardown behaviour this refactor must preserve.
            }
            audioTrack = null;
        }
    }
}
