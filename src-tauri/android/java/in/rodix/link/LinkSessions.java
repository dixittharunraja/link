package in.rodix.link;

import java.util.HashMap;
import java.util.Map;

// Which paired devices this phone is busy with right now. Two things follow from it:
//  - the core watches that connection closely (LinkRustCore.markSession), so a dropped
//    connection is noticed in seconds while something is happening, and in about a minute otherwise;
//  - a low-latency Wi-Fi lock is held while a stream or input session runs (LinkForegroundService),
//    and at no other time.
// A session is either begun and ended (a stream, a transfer), or touched by each request of a
// request-shaped feature (file browsing), which keeps it active for TOUCH_MS after the last one.
public final class LinkSessions {
    public enum Kind {
        REMOTE_CONTROL(true), CAMERA(true), INPUT(true), AUDIO(true), TRANSFER(false), SPEED_TEST(false);

        /** Whether this kind of session is latency-sensitive (holds the low-latency Wi-Fi lock). */
        final boolean realtime;

        Kind(boolean realtime) {
            this.realtime = realtime;
        }
    }

    // A request-shaped session (file browsing, input, walkie signalling, the speed test) counts as
    // busy for this long after its last request; core/transport.rs infers busy over the same window.
    static final long TOUCH_MS = 60_000;

    /** The bookkeeping, apart from the clock and the lock callback, so tests can drive it. */
    static final class Table {
        private final Map<String, int[]> open = new HashMap<>();
        private final Map<String, long[]> touched = new HashMap<>();

        private static String key(String peer, Kind kind) {
            return kind.ordinal() + ":" + peer;
        }

        synchronized void begin(String peer, Kind kind) {
            int[] n = open.get(key(peer, kind));
            if (n == null) open.put(key(peer, kind), new int[]{1}); else n[0]++;
        }

        synchronized void end(String peer, Kind kind) {
            String k = key(peer, kind);
            int[] n = open.get(k);
            if (n == null) return;
            if (--n[0] <= 0) open.remove(k);
        }

        synchronized void touch(String peer, Kind kind, long now) {
            touched.put(key(peer, kind), new long[]{now});
        }

        synchronized boolean isActive(String peer, long now) {
            String suffix = ":" + peer;
            for (String k : open.keySet()) if (k.endsWith(suffix)) return true;
            for (Map.Entry<String, long[]> e : touched.entrySet()) {
                if (e.getKey().endsWith(suffix) && now - e.getValue()[0] < TOUCH_MS) return true;
            }
            return false;
        }

        synchronized boolean anyRealtime(long now) {
            for (String k : open.keySet()) if (Kind.values()[kindOf(k)].realtime) return true;
            for (Map.Entry<String, long[]> e : touched.entrySet()) {
                if (Kind.values()[kindOf(e.getKey())].realtime && now - e.getValue()[0] < TOUCH_MS) return true;
            }
            return false;
        }

        synchronized void prune(long now) {
            touched.values().removeIf(t -> now - t[0] >= TOUCH_MS);
        }

        private static int kindOf(String key) {
            return Integer.parseInt(key.substring(0, key.indexOf(':')));
        }
    }

    private static final Table TABLE = new Table();
    // Peers with a session, re-marked in the core every TICK_S while it lasts; empty when idle, and then
    // nothing ticks.
    private static final java.util.Set<String> BUSY = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private static final long TICK_S = 30;
    private static java.util.concurrent.ScheduledFuture<?> ticking;

    private static void becameActive(String peer) {
        BUSY.add(peer);
        LinkRustCore.markSession(peer, (int) (TOUCH_MS / 1000));
        synchronized (BUSY) {
            if (ticking == null || ticking.isDone()) {
                ticking = in.rodix.link.util.LinkExecutors.timer().scheduleWithFixedDelay(
                        LinkSessions::tick, TICK_S, TICK_S, java.util.concurrent.TimeUnit.SECONDS);
            }
        }
    }
    private static volatile boolean realtimeHeld;

    private LinkSessions() {}

    private static long now() {
        return android.os.SystemClock.elapsedRealtime();
    }

    public static void begin(String peer, Kind kind) {
        if (peer == null) return;
        boolean was = TABLE.isActive(peer, now());
        TABLE.begin(peer, kind);
        updateRealtime();
        if (!was) becameActive(peer);
    }

    public static void end(String peer, Kind kind) {
        if (peer == null) return;
        TABLE.end(peer, kind);
        updateRealtime();
    }

    /** A request of this kind from or to peer just happened. */
    public static void touch(String peer, Kind kind) {
        if (peer == null) return;
        long now = now();
        boolean was = TABLE.isActive(peer, now);
        TABLE.touch(peer, kind, now);
        if (kind.realtime && !realtimeHeld) updateRealtime();
        if (!was) becameActive(peer);
    }

    static boolean isActive(String peer) {
        return peer != null && TABLE.isActive(peer, now());
    }

    /** Every TICK_S while a session runs: keeps the core watching busy peers, lets touched sessions lapse and
     *  drops the low-latency lock when they have; stops once nothing is busy. */
    static void tick() {
        long now = now();
        TABLE.prune(now);
        for (String peer : BUSY) {
            if (TABLE.isActive(peer, now)) LinkRustCore.markSession(peer, (int) (TOUCH_MS / 1000));
            else BUSY.remove(peer);
        }
        updateRealtime();
        synchronized (BUSY) {
            if (BUSY.isEmpty() && ticking != null) {
                ticking.cancel(false);
                ticking = null;
            }
        }
    }

    /** This phone streams audio or video for the core (LinkAudio.kt, LinkVideo.kt; one [owner] each): no peer of its
     *  own, same Wi-Fi lock. */
    public static void setLocalMedia(String owner, boolean on) {
        if (on) LOCAL_MEDIA.add(owner); else LOCAL_MEDIA.remove(owner);
        updateRealtime();
    }
    private static final java.util.Set<String> LOCAL_MEDIA = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private static synchronized void updateRealtime() {
        boolean want = !LOCAL_MEDIA.isEmpty() || TABLE.anyRealtime(now());
        if (want == realtimeHeld) return;
        realtimeHeld = want;
        LinkForegroundService.setLowLatency(want);
    }
}
