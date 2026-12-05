package in.rodix.link.net;

// When the /24 subnet sweep may run. The sweep (one TCP connect per address) is the last resort for
// a paired device whose address is unknown, and on a quiet network it finds nothing, so repeating it
// every minute for as long as that device stays away costs battery for nothing. It runs:
//  - at once on a network change (the device may well be on the new network), which also starts the
//    backoff over;
//  - otherwise only while the screen is on, after 1, 2, 4, 8 and then every 15 minutes.
// Pure (the clock and the screen state are passed in), so tests can pin it.
public final class LinkSweepSchedule {
    public static final long[] STEPS_MS = {60_000, 120_000, 240_000, 480_000, 900_000};

    private int sweeps;
    private long lastAt;

    /** The wait after the n-th sweep (n >= 1) before the next one. */
    public static long delayAfter(int sweepsDone) {
        int i = Math.max(0, Math.min(sweepsDone - 1, STEPS_MS.length - 1));
        return STEPS_MS[i];
    }

    /** Whether to sweep now; records the sweep when it says yes. */
    public synchronized boolean shouldSweep(long now, boolean screenOn, boolean networkChanged) {
        if (networkChanged) {
            sweeps = 1;
            lastAt = now;
            return true;
        }
        if (!screenOn) return false;
        if (sweeps > 0 && now - lastAt < delayAfter(sweeps)) return false;
        sweeps++;
        lastAt = now;
        return true;
    }

    /** Nothing is missing any more: the next need starts from the first step. */
    public synchronized void reset() {
        sweeps = 0;
    }
}
