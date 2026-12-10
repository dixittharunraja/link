package `in`.rodix.link

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import uniffi.app_lib.Audio
import uniffi.app_lib.AudioDevice
import uniffi.app_lib.AudioInput
import uniffi.app_lib.AudioOutput
import uniffi.app_lib.CaptureSource
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap

/**
 * The phone's audio for the Rust core (core/platform, `Audio`): it only moves PCM. Capture is the audio other
 * apps play (MediaProjection playback capture, after the user's consent) or the microphone, read in 10 ms
 * chunks and handed to the core as 48 kHz float; playback is a low-latency AudioTrack fed by pulling from the
 * core's jitter buffer, so a blocking write paces it. Opus, encryption and the network stay in the core.
 * A partial wake lock is held while anything runs; the low-latency Wi-Fi lock (LinkSessions) too;
 * the foreground service type per use.
 */
class LinkAudio(context: Context) : Audio {
    private val app = context.applicationContext
    private val captures = ConcurrentHashMap<UInt, Running>()
    private val players = ConcurrentHashMap<UInt, Running>()
    private val wake = app.getSystemService(PowerManager::class.java)
        ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Link:audio")
        ?.apply { setReferenceCounted(false) }

    /** A capture or playback thread and what it holds. */
    /** [wake] unblocks the thread (a write or read stuck in the audio server), before it is joined and [release]d. */
    private class Running(val thread: Thread, val wake: () -> Unit, val release: () -> Unit) {
        @Volatile var stopped = false
    }

    override fun captureStart(id: UInt, source: CaptureSource, channels: UShort, deviceId: String?, into: AudioInput): String? {
        if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return "permission_denied"
        return when (source) {
            CaptureSource.SYSTEM -> startSystem(id, channels.toInt(), into)
            CaptureSource.MICROPHONE -> startMicrophone(id, channels.toInt(), into)
        }
    }

    override fun captureStop(id: UInt) {
        captures.remove(id)?.let { stop(it) }
        updateWake()
    }

    override fun playbackStart(id: UInt, sampleRate: UInt, channels: UShort, from: AudioOutput): String? {
        val rate = sampleRate.toInt()
        val count = channels.toInt().coerceIn(1, 2)
        val mask = if (count == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
        val minimum = AudioTrack.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_FLOAT)
        if (minimum <= 0) return "unsupported_format"
        val make: () -> AudioTrack? = {
            AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(rate).setChannelMask(mask).build())
                .setBufferSizeInBytes(minimum * 2)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                .build()
                .let { made -> if (made.state == AudioTrack.STATE_INITIALIZED) made else null.also { made.release() } }
        }
        var track: AudioTrack = try {
            make() ?: return "playback_failed"
        } catch (e: Exception) {
            return "playback_failed: ${e.message}"
        }
        val trackLock = Any()
        // One native period per pull keeps the queue in the core, where the jitter buffer trims it.
        val period = nativePeriodFrames(rate)
        lateinit var running: Running
        val thread = Thread({
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO)
            try {
                track.play()
                var remakes = 0
                while (!running.stopped) {
                    val bytes = from.read(period.toUInt())
                    val written = track.write(ByteBuffer.wrap(bytes), bytes.size, AudioTrack.WRITE_BLOCKING)
                    if (written >= 0 || running.stopped) continue
                    // The audio server died (it restarts) or the output went away: a new track, a few times.
                    if (written != AudioTrack.ERROR_DEAD_OBJECT || ++remakes > MAX_TRACK_REMAKES) break
                    val fresh = runCatching { make() }.getOrNull() ?: break
                    synchronized(trackLock) {
                        if (running.stopped) {
                            fresh.release()
                            return@Thread
                        }
                        runCatching { track.release() }
                        track = fresh
                    }
                    track.play()
                }
            } catch (e: Exception) {
                android.util.Log.w(TAG, "Playback ended: ${e.message}")
            }
        }, "link-audio-out")
        running = Running(
            thread,
            wake = { synchronized(trackLock) { runCatching { track.pause(); track.flush() } } },
            release = { synchronized(trackLock) { runCatching { track.stop() }; track.release() } },
        )
        return begin(players, id, running)
    }

    override fun playbackStop(id: UInt) {
        players.remove(id)?.let { stop(it) }
        updateWake()
    }

    // A phone has one output path and one system mix: nothing to choose.
    override fun captureDevices(): List<AudioDevice> = emptyList()

    override fun outputDevices(): List<AudioDevice> = emptyList()

    private fun startSystem(id: UInt, channels: Int, into: AudioInput): String? {
        val consent = ProjectionConsentActivity.ask(app, CONSENT_TIMEOUT_SECONDS) ?: return "consent_denied"
        val manager = app.getSystemService(MediaProjectionManager::class.java) ?: return "unsupported"
        // The mediaProjection type is added after consent and before the projection is taken (Android 14
        // requires that order).
        val type = LinkForegroundService.TYPE_MEDIA_PROJECTION
        LinkForegroundService.beginUse(type)
        val projection: MediaProjection = try {
            manager.getMediaProjection(consent.resultCode, consent.data) ?: run {
                LinkForegroundService.endUse(type)
                return "consent_denied"
            }
        } catch (e: RuntimeException) {
            LinkForegroundService.endUse(type)
            return "projection_failed: ${e.message}"
        }
        // The system's own "stop sharing" ends the capture; the core then hears silence until the user stops.
        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                captureStop(id)
            }
        }, Handler(Looper.getMainLooper()))
        // Many apps tag playback as USAGE_UNKNOWN; without it their audio is silently left out.
        val config = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val record = buildRecord(channels, AudioFormat.ENCODING_PCM_16BIT) { it.setAudioPlaybackCaptureConfig(config) }
        if (record == null) {
            projection.stop()
            LinkForegroundService.endUse(type)
            return "capture_failed"
        }
        return run(id, record, channels, float = false, into) {
            projection.stop()
            LinkForegroundService.endUse(type)
        }
    }

    private fun startMicrophone(id: UInt, channels: Int, into: AudioInput): String? {
        val type = LinkForegroundService.TYPE_MICROPHONE
        // Before recording starts: Android keeps a background app's microphone silent without it.
        LinkForegroundService.beginUse(type)
        val unprocessed = app.getSystemService(AudioManager::class.java)
            ?.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true"
        val sources = if (unprocessed) listOf(MediaRecorder.AudioSource.UNPROCESSED, MediaRecorder.AudioSource.MIC) else listOf(MediaRecorder.AudioSource.MIC)
        // Best first: an unprocessed source and float (headroom for loud transients), then step down.
        for (source in sources) {
            for (float in listOf(true, false)) {
                val encoding = if (float) AudioFormat.ENCODING_PCM_FLOAT else AudioFormat.ENCODING_PCM_16BIT
                val record = buildRecord(channels, encoding) { it.setAudioSource(source) } ?: continue
                // Some devices start UNPROCESSED float recording and then fail every read: probe once.
                if (!probe(record, channels, float)) {
                    record.release()
                    continue
                }
                return run(id, record, channels, float, into) { LinkForegroundService.endUse(type) }
            }
        }
        LinkForegroundService.endUse(type)
        return "capture_failed"
    }

    private fun buildRecord(channels: Int, encoding: Int, configure: (AudioRecord.Builder) -> Unit): AudioRecord? {
        val mask = if (channels == 1) AudioFormat.CHANNEL_IN_MONO else AudioFormat.CHANNEL_IN_STEREO
        val minimum = AudioRecord.getMinBufferSize(RATE, mask, encoding)
        if (minimum <= 0) return null
        return try {
            val builder = AudioRecord.Builder()
                .setAudioFormat(AudioFormat.Builder().setEncoding(encoding).setSampleRate(RATE).setChannelMask(mask).build())
                .setBufferSizeInBytes(minimum * 2)
            configure(builder)
            val record = builder.build()
            if (record.state == AudioRecord.STATE_INITIALIZED) record else null.also { record.release() }
        } catch (e: Exception) {
            null
        }
    }

    private fun probe(record: AudioRecord, channels: Int, float: Boolean): Boolean = try {
        record.startRecording()
        val samples = CHUNK_FRAMES * channels
        val read = if (float) record.read(FloatArray(samples), 0, samples, AudioRecord.READ_BLOCKING) else record.read(ShortArray(samples), 0, samples)
        read > 0
    } catch (e: Exception) {
        false
    }

    /** Reads 10 ms chunks into the core until stopped. */
    private fun run(id: UInt, record: AudioRecord, channels: Int, float: Boolean, into: AudioInput, cleanup: () -> Unit): String? {
        val samples = CHUNK_FRAMES * channels
        val recording = runCatching {
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) record.startRecording()
            record.recordingState == AudioRecord.RECORDSTATE_RECORDING
        }.getOrDefault(false)
        if (!recording) {
            runCatching { record.release() }
            runCatching(cleanup)
            return "capture_failed"
        }
        lateinit var running: Running
        val thread = Thread({
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO)
            val out = ByteBuffer.allocate(samples * 4).order(ByteOrder.LITTLE_ENDIAN)
            val floats = FloatArray(samples)
            val shorts = ShortArray(samples)
            try {
                while (!running.stopped) {
                    val read = if (float) record.read(floats, 0, samples, AudioRecord.READ_BLOCKING) else record.read(shorts, 0, samples)
                    if (read < 0) break
                    if (read == 0) continue
                    out.clear()
                    for (i in 0 until read) out.putFloat(if (float) floats[i] else shorts[i] / 32768f)
                    into.push(out.array().copyOf(read * 4))
                }
            } catch (e: Exception) {
                android.util.Log.w(TAG, "Capture ended: ${e.message}")
            }
        }, "link-audio-in")
        running = Running(
            thread,
            wake = { runCatching { record.stop() } },
            release = {
                runCatching { record.release() }
                cleanup()
            },
        )
        return begin(captures, id, running)
    }

    /** Starts [running] as [id]; a start that throws (no threads left) takes it back. */
    private fun begin(map: MutableMap<UInt, Running>, id: UInt, running: Running): String? {
        map[id] = running
        try {
            running.thread.start()
        } catch (t: Throwable) {
            map.remove(id)
            running.stopped = true
            runCatching(running.release)
            return "audio_failed"
        }
        updateWake()
        return null
    }

    private fun stop(running: Running) {
        running.stopped = true
        // A blocked write or read is woken first; the thread must be gone before its stream is released.
        runCatching(running.wake)
        runCatching { running.thread.join(JOIN_MS) }
        runCatching(running.release)
    }

    private fun nativePeriodFrames(rate: Int): Int {
        val manager = app.getSystemService(AudioManager::class.java)
        val native = manager?.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull()
        val nativeRate = manager?.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull()
        return if (native != null && native > 0 && nativeRate == rate) native else rate / 200
    }

    @Synchronized
    private fun updateWake() {
        val lock = wake ?: return
        val busy = captures.isNotEmpty() || players.isNotEmpty()
        // Bounded so a missed release cannot drain the battery; a longer session renews it on its next start or stop.
        if (busy && !lock.isHeld) lock.acquire(WAKE_MS) else if (!busy && lock.isHeld) lock.release()
        LinkSessions.setLocalMedia("audio", busy)
    }

    private companion object {
        const val TAG = "LinkAudio"
        const val RATE = 48_000
        const val CHUNK_FRAMES = RATE / 100
        const val CONSENT_TIMEOUT_SECONDS = 60L
        const val MAX_TRACK_REMAKES = 3
        const val JOIN_MS = 200L
        const val WAKE_MS = 4 * 60 * 60 * 1000L
    }
}
