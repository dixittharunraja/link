package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Log;

public class LinkRemoteMicCapture {
    private static final String TAG = "LinkRemoteMicCapture";
    private static final int SAMPLE_RATE = 48000;
    private static final int CHANNELS = 1; // mono suits a microphone and halves bandwidth

    public interface Listener {
        void onFormatReady(int sampleRate, int channels, int bitsPerSample, boolean isFloat);
        void onChunk(byte[] pcm);
        void onError(String message);
    }

    /** A capture configuration; start() tries them from highest quality down. */
    private static class Candidate {
        final int source;
        final int encoding;
        final int bitsPerSample;
        final boolean isFloat;
        Candidate(int source, int encoding, int bitsPerSample, boolean isFloat) {
            this.source = source;
            this.encoding = encoding;
            this.bitsPerSample = bitsPerSample;
            this.isFloat = isFloat;
        }
    }

    private final Context context;
    private final Listener listener;
    private AudioRecord audioRecord;
    private LinkExecutors.Loop readThread;
    private volatile boolean running = false;
    private int activeBitsPerSample;
    private boolean activeIsFloat;

    public LinkRemoteMicCapture(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    /** AudioSource.UNPROCESSED gives the signal without platform effects, whereas some OEMs add
     *  AGC or noise suppression to AudioSource.MIC. Devices advertise support through an
     *  AudioManager property. */
    private boolean isUnprocessedSupported() {
        try {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            return am != null && "true".equals(am.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED));
        } catch (Exception e) {
            return false;
        }
    }

    private AudioRecord tryBuild(Candidate c) {
        try {
            AudioFormat format = new AudioFormat.Builder()
                    .setEncoding(c.encoding)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .build();
            int minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, c.encoding);
            if (minBuf <= 0) return null;

            AudioRecord record = new AudioRecord.Builder()
                    .setAudioSource(c.source)
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(minBuf * 2)
                    .build();
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                LinkQuiet.bestEffort(() -> record.release());
                return null;
            }
            return record;
        } catch (SecurityException e) {
            // RECORD_AUDIO revoked between start()'s check and here; start() reports the failure.
            return null;
        } catch (Exception e) {
            return null;
        }
    }

    public void start() {
        // The UI asks for the microphone before starting; this covers a grant revoked in Settings since.
        if (context.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            listener.onError("Microphone permission is not granted");
            return;
        }
        boolean unprocessedOk = isUnprocessedSupported();
        // Best first: unprocessed source and 32-bit float (headroom for loud transients), then
        // step down. 16-bit int from MIC is supported everywhere.
        Candidate[] candidates = unprocessedOk
            ? new Candidate[] {
                new Candidate(MediaRecorder.AudioSource.UNPROCESSED, AudioFormat.ENCODING_PCM_FLOAT, 32, true),
                new Candidate(MediaRecorder.AudioSource.UNPROCESSED, AudioFormat.ENCODING_PCM_16BIT, 16, false),
                new Candidate(MediaRecorder.AudioSource.MIC, AudioFormat.ENCODING_PCM_FLOAT, 32, true),
                new Candidate(MediaRecorder.AudioSource.MIC, AudioFormat.ENCODING_PCM_16BIT, 16, false),
              }
            : new Candidate[] {
                new Candidate(MediaRecorder.AudioSource.MIC, AudioFormat.ENCODING_PCM_FLOAT, 32, true),
                new Candidate(MediaRecorder.AudioSource.MIC, AudioFormat.ENCODING_PCM_16BIT, 16, false),
              };
        // The microphone foreground type, for this capture only and before recording starts (Android
        // keeps a background app's microphone silent without it); stop() drops it.
        holdingMicType = true;
        LinkForegroundService.beginUse(LinkForegroundService.TYPE_MICROPHONE);
        startWithCandidates(candidates, 0);
    }

    /** Tries candidates from index onward, moving to the next on any failure. On some devices
     *  UNPROCESSED with PCM_FLOAT initializes and starts recording but every read() returns
     *  ERROR_INVALID_OPERATION, so one probe read is required before accepting a candidate. */
    private void startWithCandidates(Candidate[] candidates, int index) {
        if (index >= candidates.length) {
            stop();
            listener.onError("Unsupported mic capture format on this device");
            return;
        }
        Candidate c = candidates[index];
        AudioRecord record = tryBuild(c);
        if (record == null) {
            startWithCandidates(candidates, index + 1);
            return;
        }

        try {
            record.startRecording();
        } catch (Exception e) {
            LinkQuiet.bestEffort(() -> record.release());
            startWithCandidates(candidates, index + 1);
            return;
        }
        if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
            LinkQuiet.bestEffort(() -> record.release());
            startWithCandidates(candidates, index + 1);
            return;
        }

        int bytesPerFrame = CHANNELS * (c.bitsPerSample / 8);
        final int READ_CHUNK_MS = 10;
        int readChunkBytes = (SAMPLE_RATE * bytesPerFrame * READ_CHUNK_MS) / 1000;
        byte[] probeBuf = new byte[readChunkBytes];
        int n = record.read(probeBuf, 0, probeBuf.length);
        if (n < 0) {
            Log.w(TAG, "Capture candidate failed on first read (source=" + c.source + " float=" + c.isFloat
                + " bits=" + c.bitsPerSample + "), error=" + n + " — falling back");
            LinkQuiet.bestEffort(() -> record.stop());
            LinkQuiet.bestEffort(() -> record.release());
            startWithCandidates(candidates, index + 1);
            return;
        }

        audioRecord = record;
        activeBitsPerSample = c.bitsPerSample;
        activeIsFloat = c.isFloat;
        Log.i(TAG, "Capturing with source=" + c.source + " bitsPerSample=" + c.bitsPerSample + " float=" + c.isFloat);
        listener.onFormatReady(SAMPLE_RATE, CHANNELS, activeBitsPerSample, activeIsFloat);

        if (n > 0) {
            byte[] chunk = new byte[n];
            System.arraycopy(probeBuf, 0, chunk, 0, n);
            listener.onChunk(chunk); // keep the audio consumed by the probe read
        }

        running = true;
        readThread = LinkExecutors.startLoop("remote-mic-read", () -> {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO);
            byte[] buf = new byte[readChunkBytes];
            while (running) {
                int r = audioRecord.read(buf, 0, buf.length);
                if (r > 0) {
                    byte[] chunk = new byte[r];
                    System.arraycopy(buf, 0, chunk, 0, r);
                    listener.onChunk(chunk);
                } else if (r < 0) {
                    listener.onError("Mic AudioRecord read error: " + r);
                    break;
                }
            }
        });
    }

    private boolean holdingMicType;

    public void stop() {
        running = false;
        if (holdingMicType) {
            holdingMicType = false;
            LinkForegroundService.endUse(LinkForegroundService.TYPE_MICROPHONE);
        }
        if (readThread != null) {
            try { readThread.join(1000); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            readThread = null;
        }
        if (audioRecord != null) {
            try {
                if (audioRecord.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    audioRecord.stop();
                }
                audioRecord.release();
            } catch (Exception ignored) {
                // Already released; nothing is held.
            }
            audioRecord = null;
        }
    }
}
