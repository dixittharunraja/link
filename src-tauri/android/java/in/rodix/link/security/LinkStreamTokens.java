package in.rodix.link.security;

import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

// The stream server's URL tokens, the Java counterpart of issue()/redeem() in core/fs_stream.rs.
// Loopback is open to every app on the phone, and a URL handed to a player can end up anywhere (a
// player's history, a log), so each URL carries its own 256-bit token that opens exactly one file of
// one device, and stops working after IDLE_MS unused or MAX_MS in any case. Nothing in the URL names
// the device or the path: a token cannot be pointed at another file. Thread-safe; the clock is
// passed in so tests can drive it.
public final class LinkStreamTokens {
    public static final long IDLE_MS = 30L * 60 * 1000;
    public static final long MAX_MS = 12L * 3600 * 1000;
    public static final int MAX_TOKENS = 256;

    /** What one token opens. */
    public static final class Grant {
        public final String deviceId;
        public final String path;
        public final long created;
        public long lastUsed;

        public Grant(String deviceId, String path, long now) {
            this.deviceId = deviceId;
            this.path = path;
            this.created = now;
            this.lastUsed = now;
        }

        public boolean live(long now) {
            return now - lastUsed < IDLE_MS && now - created < MAX_MS;
        }
    }

    private final Map<String, Grant> grants = new HashMap<>();
    private final SecureRandom random = new SecureRandom();

    /** A new token for one file. Expired tokens are dropped first and, past the cap, the least
     *  recently used one. */
    public synchronized String issue(String deviceId, String path, long now) {
        prune(now);
        while (grants.size() >= MAX_TOKENS) {
            String oldest = null;
            long oldestUse = Long.MAX_VALUE;
            for (Map.Entry<String, Grant> e : grants.entrySet()) {
                if (e.getValue().lastUsed < oldestUse) {
                    oldestUse = e.getValue().lastUsed;
                    oldest = e.getKey();
                }
            }
            grants.remove(oldest);
        }
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        StringBuilder hex = new StringBuilder(64);
        for (byte b : bytes) hex.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
        String token = hex.toString();
        grants.put(token, new Grant(deviceId, path, now));
        return token;
    }

    /** The grant for a live token (marking it used), or null. The look-up compares in constant time
     *  against every live token, so timing does not reveal a prefix. */
    public synchronized Grant redeem(String token, long now) {
        prune(now);
        if (token == null || token.length() != 64) return null;
        Grant found = null;
        for (Map.Entry<String, Grant> e : grants.entrySet()) {
            if (constantTimeEquals(e.getKey(), token)) found = e.getValue();
        }
        if (found != null) found.lastUsed = now;
        return found;
    }

    public synchronized int size() {
        return grants.size();
    }

    public synchronized void clear() {
        grants.clear();
    }

    private void prune(long now) {
        for (Iterator<Grant> it = grants.values().iterator(); it.hasNext(); ) {
            if (!it.next().live(now)) it.remove();
        }
    }

    public static boolean constantTimeEquals(String a, String b) {
        if (a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) diff |= a.charAt(i) ^ b.charAt(i);
        return diff == 0;
    }
}
