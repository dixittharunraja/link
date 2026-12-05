package in.rodix.link.util;

import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaCodec;
import android.net.wifi.WifiManager;
import android.os.PowerManager;

import org.java_websocket.WebSocket;

// Best-effort teardown and fire-and-forget sends. These run while a session is ending, a peer has
// dropped, or a socket was closed under us, so a failure here has no one to report to and must not
// stop the rest of the cleanup or hide the error that triggered it. Naming the intent once here
// replaces hundreds of identical empty catch blocks and keeps the swallow policy in one place:
// only Exception is swallowed (never Error), exactly what the inline blocks did.
public final class LinkQuiet {
    private LinkQuiet() {}

    /** A step whose failure is expected and harmless (see the class comment). */
    public interface Action {
        public void run() throws Exception;
    }

    /** Runs a step whose failure is harmless: a notice to a peer that may be gone, a stats callback. */
    public static void bestEffort(Action action) {
        try {
            action.run();
        } catch (Exception ignored) {
            // Intentional: see the class comment.
        }
    }

    /** Closes each non-null resource; one failing does not keep the others open. */
    public static void close(AutoCloseable... resources) {
        if (resources == null) return;
        for (AutoCloseable r : resources) {
            if (r == null) continue;
            try {
                r.close();
            } catch (Exception ignored) {
                // Already closed or the peer reset it; nothing left to release.
            }
        }
    }

    /** Closes a WebSocket (server side or client) with the normal code; it may already be closed. */
    public static void close(WebSocket conn) {
        if (conn == null) return;
        try {
            conn.close();
        } catch (Exception ignored) {
            // The connection is already gone, which is the state we wanted.
        }
    }

    /** Closes a WebSocket with a code the other side shows to the user; it may already be closed. */
    public static void close(WebSocket conn, int code, String reason) {
        if (conn == null) return;
        try {
            conn.close(code, reason);
        } catch (Exception ignored) {
            // The connection is already gone, which is the state we wanted.
        }
    }

    /** Sends a text frame if it can; used for notices whose loss the protocol tolerates. */
    public static void send(WebSocket conn, String text) {
        if (conn == null) return;
        try {
            conn.send(text);
        } catch (Exception ignored) {
            // A closed socket means the peer no longer needs the notice.
        }
    }

    /** Releases a held wake lock. Holding one past its use is the battery cost AGENTS.md forbids. */
    public static void release(PowerManager.WakeLock lock) {
        if (lock == null) return;
        try {
            if (lock.isHeld()) lock.release();
        } catch (Exception ignored) {
            // Released by its timeout between isHeld and release.
        }
    }

    /** Releases a held Wi-Fi lock so the radio can return to power save. */
    public static void release(WifiManager.WifiLock lock) {
        if (lock == null) return;
        try {
            if (lock.isHeld()) lock.release();
        } catch (Exception ignored) {
            // Already released elsewhere.
        }
    }

    /** Releases a held multicast lock (it costs battery while held). */
    public static void release(WifiManager.MulticastLock lock) {
        if (lock == null) return;
        try {
            if (lock.isHeld()) lock.release();
        } catch (Exception ignored) {
            // Already released elsewhere.
        }
    }

    /** Stops and frees a recorder; stop() throws if recording never started, release() must still run. */
    public static void stopAndRelease(AudioRecord record) {
        if (record == null) return;
        try {
            record.stop();
        } catch (Exception ignored) {
            // Never started, or already stopped.
        }
        try {
            record.release();
        } catch (Exception ignored) {
            // Already released.
        }
    }

    /** Stops and frees a track; stop() throws if it is uninitialised, release() must still run. */
    public static void stopAndRelease(AudioTrack track) {
        if (track == null) return;
        try {
            track.stop();
        } catch (Exception ignored) {
            // Never played, or already stopped.
        }
        try {
            track.release();
        } catch (Exception ignored) {
            // Already released.
        }
    }

    /** Stops and frees a codec; stop() throws in the released/uninitialised state, release() must still run. */
    public static void stopAndRelease(MediaCodec codec) {
        if (codec == null) return;
        try {
            codec.stop();
        } catch (Exception ignored) {
            // Not started, or already stopped.
        }
        try {
            codec.release();
        } catch (Exception ignored) {
            // Already released.
        }
    }
}
