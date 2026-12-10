package `in`.rodix.link

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.util.Range
import android.util.Size
import android.view.Display
import android.view.Surface
import uniffi.app_lib.Video
import uniffi.app_lib.VideoInput
import uniffi.app_lib.VideoSource
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The phone's screen and camera for the Rust core (core/platform, `Video`): it only captures and encodes. The
 * screen (MediaProjection, after the user's consent) or a camera (Camera2) draws straight into the hardware H.264
 * encoder's input surface; each encoded picture goes to the core, keyframes led by their SPS and PPS. WebRTC,
 * keyframe timing and the bitrate are the core's: it asks, this sets. A wake lock and the low-latency Wi-Fi lock
 * are held while anything streams; the foreground service type per use.
 */
class LinkVideo(context: Context) : Video {
    private val app = context.applicationContext
    private val streams = ConcurrentHashMap<UInt, Stream>()
    private val wake = app.getSystemService(PowerManager::class.java)
        ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Link:video")
        ?.apply { setReferenceCounted(false) }

    override fun videoStart(id: UInt, source: VideoSource, maxLong: UInt, maxShort: UInt, fps: UInt, bitrateBps: UInt, into: VideoInput): String? {
        val limit = maxLong.toInt() to maxShort.toInt()
        val started = when (source) {
            is VideoSource.Screen -> startScreen(id, limit, fps.toInt(), bitrateBps.toInt(), into)
            is VideoSource.Camera -> startCamera(id, source.front, limit, fps.toInt(), bitrateBps.toInt(), into)
        }
        updateWake()
        return started
    }

    override fun videoKeyframe(id: UInt) {
        streams[id]?.setParameter(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
    }

    override fun videoBitrate(id: UInt, bitrateBps: UInt) {
        streams[id]?.let {
            it.bitrate = bitrateBps.toInt()
            it.setParameter(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, it.bitrate)
        }
    }

    override fun videoStop(id: UInt) {
        streams.remove(id)?.stop()
        updateWake()
    }

    // MediaCodec's H.264 encoder is part of every phone this app supports; a failure shows when a stream starts.
    override fun videoReady(): Boolean = true

    override fun asksBeforeSharing(): Boolean = true

    private fun startScreen(id: UInt, limit: Pair<Int, Int>, fps: Int, bitrate: Int, into: VideoInput): String? {
        val consent = ProjectionConsentActivity.ask(app, CONSENT_TIMEOUT_SECONDS) ?: return "consent_denied"
        val manager = app.getSystemService(MediaProjectionManager::class.java) ?: return "unsupported"
        // The mediaProjection type is added after consent and before the projection is taken (Android 14 order).
        val type = LinkForegroundService.TYPE_MEDIA_PROJECTION
        LinkForegroundService.beginUse(type)
        val projection: MediaProjection = try {
            manager.getMediaProjection(consent.resultCode, consent.data)
        } catch (e: RuntimeException) {
            null
        } ?: run {
            LinkForegroundService.endUse(type)
            return "consent_denied"
        }
        val stream = Stream(into, limit, fps, bitrate, type)
        stream.onRelease { runCatching { projection.stop() } }
        // Registered before the display is made (required), so the system's "stop sharing" ends the session.
        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                into.end("stopped")
            }
        }, stream.handler)
        val (width, height) = screenSize()
        if (!stream.encodeAt(width, height)) return fail(stream, "encoder_failed")
        val display = try {
            projection.createVirtualDisplay(
                "Link screen", stream.width, stream.height, app.resources.displayMetrics.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, stream.surface, null, stream.handler,
            )
        } catch (e: RuntimeException) {
            null
        } ?: return fail(stream, "capture_failed")
        stream.display = display
        stream.onRelease { display.release() }
        followRotation(stream)
        return run(id, stream)
    }

    /** Turning the phone swaps the picture's edges: the display and the encoder are remade at the new size. */
    private fun followRotation(stream: Stream) {
        val displays = app.getSystemService(DisplayManager::class.java) ?: return
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayChanged(displayId: Int) {
                if (displayId != Display.DEFAULT_DISPLAY || stream.stopped) return
                val (width, height) = screenSize()
                if ((width > height) == (stream.width > stream.height)) return
                stream.reencodeAt(width, height, app.resources.displayMetrics.densityDpi)
            }
            override fun onDisplayAdded(displayId: Int) {}
            override fun onDisplayRemoved(displayId: Int) {}
        }
        displays.registerDisplayListener(listener, stream.handler)
        stream.onRelease { displays.unregisterDisplayListener(listener) }
    }

    @SuppressLint("MissingPermission")
    private fun startCamera(id: UInt, front: Boolean, limit: Pair<Int, Int>, fps: Int, bitrate: Int, into: VideoInput): String? {
        if (app.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return "permission_denied"
        val manager = app.getSystemService(CameraManager::class.java) ?: return "unsupported"
        val facing = if (front) CameraCharacteristics.LENS_FACING_FRONT else CameraCharacteristics.LENS_FACING_BACK
        val cameraId = runCatching {
            manager.cameraIdList.firstOrNull { manager.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == facing }
                ?: manager.cameraIdList.firstOrNull()
        }.getOrNull() ?: return "no_camera"
        val characteristics = manager.getCameraCharacteristics(cameraId)
        val sizes = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)?.getOutputSizes(MediaCodec::class.java)
        val size = pickCameraSize(sizes, limit) ?: return "unsupported"
        val type = LinkForegroundService.TYPE_CAMERA
        LinkForegroundService.beginUse(type)
        val stream = Stream(into, limit, fps, bitrate, type)
        if (!stream.encodeAt(size.width, size.height)) return fail(stream, "encoder_failed")
        val opened = CountDownLatch(1)
        var camera: CameraDevice? = null
        var lost: String? = null
        try {
            manager.openCamera(cameraId, object : CameraDevice.StateCallback() {
                override fun onOpened(device: CameraDevice) {
                    // Too late: the start gave up (timeout) or the stream already stopped. Nothing else will close it.
                    synchronized(opened) {
                        if (opened.count == 0L || stream.stopped) {
                            device.close()
                            return
                        }
                        camera = device
                        opened.countDown()
                    }
                }
                override fun onDisconnected(device: CameraDevice) {
                    // Another app took the camera: the session ends.
                    device.close()
                    lost = "camera_lost"
                    opened.countDown()
                    into.end("camera_lost")
                }
                override fun onError(device: CameraDevice, error: Int) {
                    device.close()
                    lost = "camera_error_$error"
                    opened.countDown()
                    into.end("camera_error_$error")
                }
            }, stream.handler)
        } catch (e: Exception) {
            return fail(stream, "camera_failed")
        }
        if (!opened.await(CAMERA_OPEN_SECONDS, TimeUnit.SECONDS)) {
            synchronized(opened) { opened.countDown() }
            camera?.close()
            return fail(stream, "camera_timeout")
        }
        val device = camera ?: return fail(stream, lost ?: "camera_failed")
        stream.onRelease { device.close() }
        val configured = CountDownLatch(1)
        var session: CameraCaptureSession? = null
        try {
            @Suppress("DEPRECATION")
            device.createCaptureSession(listOf(stream.surface), object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) {
                    session = s
                    configured.countDown()
                }
                override fun onConfigureFailed(s: CameraCaptureSession) {
                    configured.countDown()
                }
            }, stream.handler)
        } catch (e: Exception) {
            return fail(stream, "camera_failed")
        }
        if (!configured.await(CAMERA_OPEN_SECONDS, TimeUnit.SECONDS)) return fail(stream, "camera_timeout")
        val capture = session ?: return fail(stream, "camera_failed")
        try {
            val request = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
                addTarget(stream.surface!!)
                bestFpsRange(characteristics, fps)?.let { set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, it) }
            }.build()
            capture.setRepeatingRequest(request, null, stream.handler)
        } catch (e: Exception) {
            return fail(stream, "camera_failed")
        }
        return run(id, stream)
    }

    /** The largest camera size that fits the limit (the camera cannot be scaled on its way to the encoder). */
    private fun pickCameraSize(sizes: Array<Size>?, limit: Pair<Int, Int>): Size? {
        val fitting = sizes?.filter { maxOf(it.width, it.height) <= limit.first && minOf(it.width, it.height) <= limit.second && it.width % 2 == 0 && it.height % 2 == 0 }
        return fitting?.maxByOrNull { it.width.toLong() * it.height } ?: sizes?.minByOrNull { it.width.toLong() * it.height }
    }

    /** The steadiest frame-rate range that reaches [fps]: a fixed one if the camera has it, else the highest top. */
    private fun bestFpsRange(characteristics: CameraCharacteristics, fps: Int): Range<Int>? {
        val ranges = characteristics.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES) ?: return null
        val target = minOf(fps, 30)
        return ranges.filter { it.upper == target }.maxByOrNull { it.lower } ?: ranges.maxByOrNull { it.upper }
    }

    private fun run(id: UInt, stream: Stream): String? {
        streams[id] = stream
        stream.startOutput()
        return null
    }

    private fun fail(stream: Stream, reason: String): String {
        stream.stop()
        return reason
    }

    private fun screenSize(): Pair<Int, Int> = LinkScreen.realSize(app).let { it[0] to it[1] }

    @Synchronized
    private fun updateWake() {
        val lock = wake ?: return
        val busy = streams.isNotEmpty()
        // Bounded so a missed release cannot drain the battery; a longer session renews it on its next start or stop.
        if (busy && !lock.isHeld) lock.acquire(WAKE_MS) else if (!busy && lock.isHeld) lock.release()
        LinkSessions.setLocalMedia("video", busy)
    }

    /**
     * One stream: its encoder (remade when the picture's edges swap), the thread that hands its output to the core,
     * and what has to be released when it stops, last first.
     */
    private class Stream(
        val into: VideoInput,
        val limit: Pair<Int, Int>,
        val fps: Int,
        @Volatile var bitrate: Int,
        val foregroundType: Int,
    ) {
        private val thread = HandlerThread("Link:video").apply { start() }
        val handler = Handler(thread.looper)
        private val releases = ArrayList<() -> Unit>()
        @Volatile var stopped = false
        @Volatile private var codec: MediaCodec? = null
        @Volatile var surface: Surface? = null
        @Volatile var display: VirtualDisplay? = null
        @Volatile var width = 0
        @Volatile var height = 0
        @Volatile private var config: ByteArray? = null
        private var output: Thread? = null

        fun onRelease(release: () -> Unit) {
            synchronized(releases) { releases.add(release) }
        }

        /** Makes the encoder for a [w] × [h] source, shrunk to the limit; false when the phone has none that works. */
        fun encodeAt(w: Int, h: Int): Boolean {
            val (ew, eh) = LinkVideoMath.fitSupported(w, h, limit.first, limit.second, ::encoderTakes)
            val made = makeEncoder(ew, eh) ?: return false
            codec = made.first
            surface = made.second
            width = ew
            height = eh
            into.size(ew.toUInt(), eh.toUInt())
            return true
        }

        /** The screen turned: a new encoder at the new size takes over the display, then the old one goes. */
        fun reencodeAt(w: Int, h: Int, dpi: Int) {
            val old = codec
            val oldSurface = surface
            if (!encodeAt(w, h)) {
                into.end("encoder_failed")
                return
            }
            if (stopped) {
                // stop() ran while the new encoder was made: it released one of the two, so both go (twice is harmless).
                listOf(codec, old).forEach { c -> runCatching { c?.release() } }
                listOf(surface, oldSurface).forEach { sf -> runCatching { sf?.release() } }
                return
            }
            config = null
            display?.resize(width, height, dpi)
            display?.surface = surface
            runCatching { old?.stop() }
            runCatching { old?.release() }
            runCatching { oldSurface?.release() }
        }

        private fun encoderTakes(w: Int, h: Int): Boolean = runCatching {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_AVC, true) } &&
                    info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).videoCapabilities?.isSizeSupported(w, h) == true
            }
        }.getOrDefault(true)

        private fun makeEncoder(w: Int, h: Int): Pair<MediaCodec, Surface>? {
            // Baseline first (what the session offers); some encoders refuse a profile, so then without one.
            for (baseline in listOf(true, false)) {
                val codec = runCatching { MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC) }.getOrNull() ?: return null
                val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
                    setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                    setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
                    setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
                    setInteger(MediaFormat.KEY_FRAME_RATE, fps)
                    // Keyframes come when the core asks; this is only a backstop.
                    setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, I_FRAME_BACKSTOP_SECONDS)
                    // A still screen draws nothing; the last picture is sent again so a keyframe asked for still comes.
                    setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, REPEAT_AFTER_US)
                    setInteger(MediaFormat.KEY_PRIORITY, 0)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setInteger(MediaFormat.KEY_LATENCY, 1)
                    if (baseline) setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)
                }
                try {
                    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                    val input = codec.createInputSurface()
                    codec.start()
                    return codec to input
                } catch (e: Exception) {
                    codec.release()
                }
            }
            return null
        }

        fun setParameter(key: String, value: Int) {
            runCatching { codec?.setParameters(Bundle().apply { putInt(key, value) }) }
        }

        /** Hands every encoded picture to the core until stopped or the core stops taking them. */
        fun startOutput() {
            output = Thread({
                val info = MediaCodec.BufferInfo()
                while (!stopped) {
                    val current = codec ?: break
                    try {
                        val index = current.dequeueOutputBuffer(info, DEQUEUE_US)
                        if (index < 0) continue
                        val buffer = current.getOutputBuffer(index)
                        val bytes = ByteArray(info.size)
                        buffer?.position(info.offset)
                        buffer?.get(bytes, 0, info.size)
                        current.releaseOutputBuffer(index, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                            config = bytes
                            continue
                        }
                        val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
                        val frame = if (key) LinkVideoMath.withParameterSets(bytes, config) else bytes
                        if (frame.isNotEmpty() && !into.push(frame)) break
                    } catch (e: IllegalStateException) {
                        // The encoder was swapped (the screen turned) or stopped under us.
                        if (current === codec && !stopped) {
                            into.end("encoder_failed")
                            break
                        }
                    }
                }
            }, "Link:video-out").apply { start() }
        }

        fun stop() {
            stopped = true
            runCatching { output?.join(JOIN_MS) }
            val toRelease = synchronized(releases) { releases.reversed().also { releases.clear() } }
            toRelease.forEach { runCatching(it) }
            runCatching { codec?.stop() }
            runCatching { codec?.release() }
            runCatching { surface?.release() }
            codec = null
            LinkForegroundService.endUse(foregroundType)
            thread.quitSafely()
        }
    }

    private companion object {
        const val CONSENT_TIMEOUT_SECONDS = 60L
        const val CAMERA_OPEN_SECONDS = 5L
        const val JOIN_MS = 300L
        const val DEQUEUE_US = 20_000L
        const val REPEAT_AFTER_US = 250_000L
        const val I_FRAME_BACKSTOP_SECONDS = 60
        const val WAKE_MS = 4 * 60 * 60 * 1000L
    }
}
