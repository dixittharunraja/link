package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.audio.LinkAudioMath;

// The UDP leg of the Audio Relay listener, split out of LinkAudioSinkClient so the control socket
// code is not interleaved with the per-packet path. Opens the session's UDP socket, authenticates
// and decrypts each frame, puts them back in order, decodes them and feeds LinkAudioSinkPlayback,
// and drives drift correction and the once-a-second stats from the same thread.

import android.media.AudioTrack;
import android.util.Base64;
import android.util.Log;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class LinkAudioSinkReceiver {
    private static final String TAG = "LinkAudioSinkClient";
    private static final long STATS_INTERVAL_MS = 1000;

    private final LinkAudioSinkClient.Listener listener;
    private final LinkAudioSinkPlayback playback;
    private final LinkAudioMath.ClockOffset clock;
    // Sends a fresh round of clock probes over the control socket, which this class does not own.
    private final Runnable startClockSync;

    private DatagramSocket udpSocket;
    private LinkExecutors.Loop udpReceiveThread;
    private volatile boolean udpRunning = false;
    private byte[] sessionKey;
    private SecretKeySpec sessionKeySpec; // cached per key, rebuilt when sessionKey changes
    private final LinkAudioMath.Reorder reorder = new LinkAudioMath.Reorder();
    // The host's and this device's audio clocks run at slightly different rates, so playback
    // slowly drifts away from the live capture; see LinkAudioMath.Drift.
    private final LinkAudioMath.Drift drift = new LinkAudioMath.Drift();
    private long lastStatsEmitMs = 0;
    private int chunksReceived = 0;

    // Reused for every packet: Cipher.getInstance() provider lookup is costly enough on Android to
    // make the receive thread fall behind at this packet rate. init() with a fresh IV per packet
    // is cheap.
    private Cipher decryptCipher;
    // Created on the WebSocket thread on each "format" message; fed from the UDP receive thread,
    // so volatile.
    private volatile LinkOpusDecoder opusDecoder;

    LinkAudioSinkReceiver(LinkAudioSinkClient.Listener listener, LinkAudioSinkPlayback playback,
                          LinkAudioMath.ClockOffset clock, Runnable startClockSync) {
        this.listener = listener;
        this.playback = playback;
        this.clock = clock;
        this.startClockSync = startClockSync;
    }

    /** A new format replaces the old decoder; it is released rather than leaked with its codec and
     *  callback thread. Every host sends Opus. */
    void resetDecoder(int sampleRate, int channels) {
        LinkOpusDecoder previous = opusDecoder;
        opusDecoder = null;
        if (previous != null) previous.release();
        try {
            opusDecoder = new LinkOpusDecoder(sampleRate, channels, LinkAudioMath.OPUS_FRAME_MS * 1000, this::onDecodedPcm);
        } catch (Exception e) {
            Log.e(TAG, "Failed to initialize Opus decoder", e);
            listener.onError("This device could not start an Opus decoder, so the audio cannot play.");
        }
    }

    /** Opens the session's UDP socket and sends the "hello" datagram that tells the host where to
     *  send audio. The UDP port is controlPort + 1: Audio Relay and Walkie Talkie's listening leg
     *  use different port pairs, so it is never hardcoded. */
    void start(String hostAddress, int controlPort, String connId, String udpKeyBase64) {
        if (connId == null || udpKeyBase64 == null) {
            Log.w(TAG, "admitted message missing connId/udpKey — cannot set up UDP audio");
            return;
        }
        try {
            sessionKey = Base64.decode(udpKeyBase64, Base64.NO_WRAP);
            sessionKeySpec = null;
            reorder.reset();
            drift.reset();
            decryptCipher = Cipher.getInstance("AES/GCM/NoPadding");
            udpSocket = new DatagramSocket();
            // The host sends bursts of sub-packets (MAX_UDP_PCM_BYTES each), and the OS default
            // receive buffer can drop the tail of a burst if this thread is briefly descheduled.
            // 128 KB is about 10x a worst-case burst; much larger would only hide a backlog as
            // added latency.
            udpSocket.setReceiveBufferSize(1 << 17); // 128KB
            udpSocket.send(new DatagramPacket(
                connId.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                connId.getBytes(java.nio.charset.StandardCharsets.UTF_8).length,
                InetAddress.getByName(hostAddress), controlPort + 1));

            udpRunning = true;
            udpReceiveThread = LinkExecutors.startLoop("LinkAudioSinkClient-udp", () -> {
                byte[] buf = new byte[LinkAudioMath.MAX_PACKET_BYTES];
                while (udpRunning) {
                    DatagramPacket packet = new DatagramPacket(buf, buf.length);
                    try {
                        udpSocket.receive(packet);
                    } catch (Exception e) {
                        // A closed socket fails every receive at once; stop instead of spinning on it.
                        if (!udpRunning || udpSocket.isClosed()) break;
                        Log.w(TAG, "UDP receive error", e);
                        continue;
                    }
                    handleUdpFrame(packet.getData(), packet.getLength());
                }
            });
        } catch (Exception e) {
            listener.onError("Failed to set up UDP audio socket: " + e.getMessage());
        }
    }

    private void handleUdpFrame(byte[] data, int length) {
        // Frame layout: [seq:4][ts:6][nonce:12][encrypted payload + 16-byte GCM tag]
        if (sessionKey == null || length < LinkAudioMath.MIN_FRAME_BYTES) return;

        int seq = LinkAudioMath.frameSeq(data);
        long captureMs = LinkAudioMath.frameCaptureMs(data);
        long arrivalMs = System.currentTimeMillis();
        updateDriftCorrection(captureMs, arrivalMs);

        byte[] nonce = java.util.Arrays.copyOfRange(data, LinkAudioMath.NONCE_OFFSET, LinkAudioMath.HEADER_BYTES);
        byte[] ciphertext = java.util.Arrays.copyOfRange(data, LinkAudioMath.HEADER_BYTES, length);

        byte[] payload;
        try {
            SecretKeySpec keySpec = sessionKeySpec;
            if (keySpec == null) sessionKeySpec = keySpec = new SecretKeySpec(sessionKey, "AES");
            decryptCipher.init(Cipher.DECRYPT_MODE, keySpec, new GCMParameterSpec(128, nonce));
            payload = decryptCipher.doFinal(ciphertext); // throws on auth-tag mismatch (wrong key, corrupted or spoofed)
        } catch (Exception e) {
            return; // drop silently, as desktop's core/audio_sink.rs does
        }

        reorder.accept(seq, payload, this::deliver);
    }

    /** Updates the smoothed play-offset and adjusts the playback rate to cancel drift. Runs on the
     *  UDP receive thread; if the track is not playing yet the rate update is simply skipped. */
    private void updateDriftCorrection(long captureMs, long arrivalMs) {
        int phase = drift.add(arrivalMs - captureMs);
        if (phase != LinkAudioMath.Drift.TRACKING) {
            if (phase == LinkAudioMath.Drift.BASELINE_READY) {
                Log.i(TAG, "Drift correction baseline established: " + drift.baselineOffsetMs() + " ms");
            }
            return;
        }

        int correctedRate = LinkAudioMath.correctedPlaybackRate(playback.sampleRate(), drift.driftMs());
        AudioTrack track = playback.track();
        playback.applyPlaybackRate(track, correctedRate);

        emitStatsThrottled(track);
    }

    private void emitStatsThrottled(AudioTrack track) {
        long now = System.currentTimeMillis();
        if (now - lastStatsEmitMs < STATS_INTERVAL_MS) return;
        lastStatsEmitMs = now;

        final int underruns = underrunCount(track);

        playback.adaptBuffer(track, underruns);

        if (clock.resyncDue(now)) {
            startClockSync.run();
        }

        int sampleRate = playback.sampleRate();
        final int bufferMs = track != null && LinkAudioMath.isPcmFormatKnown(sampleRate, playback.channels(), playback.bitsPerSample())
            ? LinkAudioMath.framesToMs(track.getBufferSizeInFrames(), sampleRate)
            : 0;

        boolean clockOffsetKnown = clock.known();
        long clockOffsetMs = clock.offsetMs();
        double smoothedOffsetMs = drift.smoothedOffsetMs();
        long reportedLatencyMs = LinkAudioMath.reportedLatencyMs(smoothedOffsetMs, clockOffsetMs, clockOffsetKnown);

        // A negative synced reading is physically impossible and indicates a bad clock estimate.
        if (clockOffsetKnown && reportedLatencyMs < 0) {
            Log.w(TAG, "Negative synced latency (" + reportedLatencyMs + " ms) — clock correction is wrong: "
                + "raw=" + Math.round(smoothedOffsetMs) + " offset=" + clockOffsetMs);
        }

        int dropped = playback.droppedChunks();
        LinkQuiet.bestEffort(() -> listener.onStats(reportedLatencyMs, bufferMs, underruns, dropped, clockOffsetKnown));
    }

    private static int underrunCount(AudioTrack track) {
        if (track == null) return 0;
        try {
            return track.getUnderrunCount();
        } catch (Exception releasedUnderUs) {
            // The track was released by a concurrent stop; report no underruns for this tick.
            return 0;
        }
    }

    private void deliver(byte[] payload) {
        if (payload.length < 1) return;
        byte codecTag = payload[0];
        byte[] body = new byte[payload.length - 1];
        System.arraycopy(payload, 1, body, 0, body.length);

        if (codecTag == LinkAudioMath.CODEC_TAG_OPUS) {
            LinkOpusDecoder decoder = opusDecoder;
            if (decoder == null) return; // unavailable — already surfaced via onError() in resetDecoder
            try {
                // Its PCM comes back through onDecodedPcm, on the decoder's own thread.
                decoder.decode(body);
            } catch (Exception e) {
                Log.w(TAG, "Opus decode failed for a frame, dropping it", e);
            }
        } else {
            Log.w(TAG, "Unknown codec tag " + codecTag + " — dropping frame");
        }
    }

    /** Takes decoded PCM from the Opus decoder's callback thread. */
    private void onDecodedPcm(byte[] pcm) {
        chunksReceived++;
        if (chunksReceived == 1) {
            Log.i(TAG, "First audio chunk received: " + pcm.length + " bytes. audioTrack=" + (playback.track() != null ? "ready" : "NULL (format never arrived?)"));
        } else if (chunksReceived % 200 == 0) {
            Log.i(TAG, "Chunks received so far: " + chunksReceived);
        }
        playback.play(pcm);
    }

    void stop() {
        udpRunning = false;
        if (udpSocket != null) {
            udpSocket.close(); // unblocks the receive thread's blocking receive() call
            udpSocket = null;
        }
        if (udpReceiveThread != null) {
            try { udpReceiveThread.join(2000); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            udpReceiveThread = null;
        }
        sessionKey = null;
        sessionKeySpec = null;
        decryptCipher = null;
        reorder.clearHeld();
        if (opusDecoder != null) {
            opusDecoder.release();
            opusDecoder = null;
        }
    }
}
