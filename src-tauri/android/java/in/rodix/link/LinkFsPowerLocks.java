package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;

import android.content.Context;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

// The file server's wake lock lifecycle, on its own because it is the battery-critical
// part of LinkFsServer (AGENTS.md: nothing may hold the radio or CPU up while idle) and its rules are
// easier to audit away from request handling.
//
// Held while the PC is actually using the drive: the partial wake lock keeps the CPU serving
// requests with the screen off. There is no Wi-Fi lock: the high-performance mode is deprecated and
// does nothing on Android 14+, and the low-latency one is kept for streams and input (LinkSessions). The PC keeps
// the drive mounted all day, so holding them for the whole connection would keep the radio and CPU up
// around the clock: they are taken on a request and let go once no request has arrived for
// ACTIVITY_HOLD_MS. One delayed check per hold period decides; requests in between only write a
// timestamp.
final class LinkFsPowerLocks {
    private static final String TAG = "LinkFsServer";
    private static final long ACTIVITY_HOLD_MS = 45_000;
    // The wake lock's own timeout, a safety net should the release check never run.
    private static final long WAKE_LOCK_TIMEOUT_MS = ACTIVITY_HOLD_MS * 2;

    private PowerManager.WakeLock wakeLock;
    private int activeConnections = 0;
    private final Object lockGuard = new Object();
    private volatile long lastActivityMs;
    private volatile boolean locksHeld;
    // Runs the release check; separate from the channel reaper so neither delays the other.
    private final ScheduledExecutorService idleTimer = LinkExecutors.newScheduler("link-fs-power-locks-timer");
    // The one pending check, cancelled on release so a re-acquire never starts a second chain.
    private ScheduledFuture<?> idleCheckFuture;

    LinkFsPowerLocks(Context context) {
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Link:fs-cpu");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to create the wake lock; transfers still work, but may stall with the screen off", e);
        }
    }

    /** Called once per authenticated connection; connecting counts as activity. */
    void onAuthenticatedConnect() {
        synchronized (lockGuard) {
            activeConnections++;
        }
        noteActivity();
    }

    /** Called once per authenticated disconnect. Releases the locks at once when the last client leaves. */
    void onAuthenticatedDisconnect() {
        synchronized (lockGuard) {
            if (activeConnections > 0) activeConnections--;
            if (activeConnections == 0) releaseLocksLocked();
        }
    }

    /** A request arrived: keep (or take) the locks for another ACTIVITY_HOLD_MS. Cheap on the hot path. */
    void noteActivity() {
        lastActivityMs = SystemClock.elapsedRealtime();
        if (locksHeld) return;
        synchronized (lockGuard) {
            if (locksHeld || activeConnections == 0) return;
            // A lock that cannot be taken only costs latency; requests are still served.
            LinkQuiet.bestEffort(() -> { if (wakeLock != null) wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS); });
            locksHeld = true;
            scheduleIdleCheck(ACTIVITY_HOLD_MS);
        }
    }

    private void scheduleIdleCheck(long delayMs) {
        try {
            idleCheckFuture = idleTimer.schedule(this::idleCheck, delayMs, TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.RejectedExecutionException stopped) {
            // Server stopping: stop() releases the locks.
        }
    }

    private void idleCheck() {
        synchronized (lockGuard) {
            if (!locksHeld) return;
            long idle = SystemClock.elapsedRealtime() - lastActivityMs;
            if (idle >= ACTIVITY_HOLD_MS) {
                releaseLocksLocked();
                Log.d(TAG, "FS idle, released the wake lock.");
                return;
            }
            // Still busy: renew the timed wake lock and look again when this burst could have ended.
            LinkQuiet.bestEffort(() -> { if (wakeLock != null) wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS); });
            scheduleIdleCheck(ACTIVITY_HOLD_MS - idle);
        }
    }

    private void releaseLocksLocked() {
        locksHeld = false;
        if (idleCheckFuture != null) {
            idleCheckFuture.cancel(false);
            idleCheckFuture = null;
        }
        LinkQuiet.release(wakeLock);
    }

    /** Stops the release timer; the server then calls releaseAll() once its channels are closed. */
    void stopTimer() {
        idleTimer.shutdownNow();
    }

    /** Releases the locks even if clients are still counted, so they cannot leak past stop(). */
    void releaseAll() {
        synchronized (lockGuard) {
            activeConnections = 0;
            releaseLocksLocked();
        }
    }
}
