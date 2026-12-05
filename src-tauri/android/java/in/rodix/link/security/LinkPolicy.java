package in.rodix.link.security;

// Security decisions that depend only on plain values, kept free of Android classes so the JVM unit
// tests (app/src/test) can check them without a device. The callers gather the facts (who sent a
// packet, which mode a guest was admitted in, a notification's visibility) and ask here.

import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.regex.Pattern;

public final class LinkPolicy {
    private LinkPolicy() {}

    // ---- Device ids ----

    // Real ids are 32 lowercase hex characters (Uuid::new_v4().simple() in core/identity.rs, and
    // LinkIdentity.generateDeviceId here); older desktop builds stored the hyphenated 36-character
    // form. The range also leaves room for both cases. Anything else, including the "guest-rc:"
    // stand-in ids this phone gives unpaired guests, cannot be a peer's id.
    private static final Pattern DEVICE_ID_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{32,38}$");

    public static boolean isValidDeviceId(String id) {
        return id != null && DEVICE_ID_PATTERN.matcher(id).matches();
    }

    // ---- Remote control ----

    /** The join mode that lets an unpaired guest watch and steer the screen. */
    public static final String GUEST_MODE_REMOTE_CONTROL = "remotecontrol";

    /** Whether a guest admitted in admittedMode (null when no guest is admitted at that address)
     *  may send remote-control signalling and input. Touchpad or presenter guests may not. */
    public static boolean guestMayRemoteControl(String admittedMode) {
        return GUEST_MODE_REMOTE_CONTROL.equals(admittedMode);
    }

    /**
     * Whether a link.remotecontrol.signal may reach the running stream. Only the device the stream
     * was started for may answer its offer or add ICE candidates; anyone else could otherwise take
     * the picture over. A "request" restarts the negotiation, so it also needs the sender to still
     * hold the permission (paired device) or remote-control admission (guest), which turning the
     * permission off mid-session therefore ends.
     */
    public static boolean acceptRemoteControlSignal(String senderId, String targetId, String type, boolean senderPermitted) {
        if (senderId == null || targetId == null || !senderId.equals(targetId)) return false;
        return !"request".equals(type) || senderPermitted;
    }

    // ---- Notification mirroring ----

    public static boolean acceptSpecialKey(int code, boolean presenterAllowed, boolean remoteInputAllowed) {
        if (remoteInputAllowed) return true;
        // A presenter only turns slides. Arrows are left out on purpose: on Android 13+ they move focus between
        // controls, and with Enter or paste they would let "Remote input off" be steered around.
        if (!presenterAllowed) return false;
        return code == 8 || code == 9 || code == 14 || code == 25; // PAGE_UP, PAGE_DOWN, ESCAPE, FULLSCREEN
    }

    /**
     * Whether a paired device's tap, swipe or key may be injected. The switch alone is not enough: the
     * input must come from the device this phone is streaming its screen to, while that stream runs.
     * The stream only exists after the owner accepted the screen-capture prompt on this phone, so
     * remote control with no session (or with a camera stream, which has no screen to steer) does
     * nothing.
     */
    public static boolean acceptRemoteControlInput(String senderId, boolean permitted, boolean streaming, boolean cameraMode, String viewerId) {
        return permitted && streaming && !cameraMode && senderId != null && senderId.equals(viewerId);
    }

    /** The paired device's own switch a guest mode needs when that device joins a guest tool (it
     *  joins without the PIN, so its switches decide). Mirrors mode_permission() in core/input_guest.rs. */
    public static String guestModePermission(String mode) {
        if ("presenter".equals(mode)) return "presenter";
        if ("remotecontrol".equals(mode) || "extendscreen".equals(mode)) return "remotecontrol";
        return "remoteinput";
    }

    public static final int MIRROR_SKIP = 0;
    public static final int MIRROR_FULL = 1;
    public static final int MIRROR_REDACTED = 2;

    // android.app.Notification.VISIBILITY_* and Ranking.VISIBILITY_NO_OVERRIDE, copied so this class
    // needs no Android classes.
    public static final int VISIBILITY_SECRET = -1;
    public static final int VISIBILITY_PRIVATE = 0;
    public static final int VISIBILITY_NO_OVERRIDE = -1000;

    /**
     * How a notification is mirrored. appVisibility is Notification.visibility; userOverride is the
     * lock-screen setting the user chose for that app or channel (VISIBILITY_NO_OVERRIDE when none).
     * texts are the title, text and ticker that would be sent.
     *
     * Secret notifications never leave the phone. A notification is redacted when the user asked
     * for its content to be hidden on the lock screen, or when it looks like a one-time code: a PC
     * on the desk is about as exposed as a lock screen. The app's own default (VISIBILITY_PRIVATE
     * is what nearly every app leaves it at) is not treated as a request to hide, or no message
     * would ever be mirrored with its text.
     */
    public static int notificationMirrorMode(int appVisibility, int userOverride, String... texts) {
        int effective = userOverride != VISIBILITY_NO_OVERRIDE ? userOverride : appVisibility;
        if (effective == VISIBILITY_SECRET) return MIRROR_SKIP;
        if (userOverride == VISIBILITY_PRIVATE) return MIRROR_REDACTED;
        if (texts != null) {
            for (String t : texts) {
                if (looksLikeOneTimeCode(t)) return MIRROR_REDACTED;
            }
        }
        return MIRROR_FULL;
    }

    // A word that sign-in and payment codes are announced with, and a 4-8 digit number (optionally
    // split in two by a space or hyphen, as some banks print them) standing on its own.
    private static final Pattern OTP_KEYWORD = Pattern.compile(
            "(?iu)(\\bcodes?\\b|\\botp\\b|passcode|one[- ]?time|verification|verify|\\bpin\\b|2fa|two[- ]factor)");
    // Not part of a longer number, a decimal or a thousands-grouped amount.
    private static final Pattern OTP_NUMBER = Pattern.compile(
            "(?<![\\d.,])(\\d{4,8}|\\d{3}[- ]\\d{3}|\\d{4}[- ]\\d{4})(?!\\d|[.,]\\d)");

    /** Whether text reads like a one-time code ("Your code is 123456", "OTP: 4821"). */
    public static boolean looksLikeOneTimeCode(String text) {
        if (text == null || text.length() < 4) return false;
        return OTP_KEYWORD.matcher(text).find() && OTP_NUMBER.matcher(text).find();
    }

    // ---- Networks ----

    /** True for loopback, link-local, private IPv4 ranges and IPv6 unique-local addresses: a device
     *  on the same Wi-Fi or hotspot. Mobile-data, VPN and other routed addresses are false. */
    public static boolean isLocalNetworkAddress(InetAddress address) {
        if (address == null) return false;
        if (address.isLoopbackAddress() || address.isLinkLocalAddress() || address.isSiteLocalAddress()) return true;
        if (address instanceof Inet6Address) {
            byte[] raw = address.getAddress();
            if ((raw[0] & 0xfe) == 0xfc) return true; // fc00::/7 unique local
            // An IPv4 address carried in IPv6 (::ffff:a.b.c.d) is judged as the IPv4 address.
            boolean mapped = true;
            for (int i = 0; i < 10; i++) if (raw[i] != 0) { mapped = false; break; }
            if (mapped && raw[10] == (byte) 0xff && raw[11] == (byte) 0xff) {
                try {
                    return isLocalNetworkAddress(InetAddress.getByAddress(new byte[]{raw[12], raw[13], raw[14], raw[15]}));
                } catch (Exception e) {
                    return false;
                }
            }
        }
        return false;
    }

    // ---- Rate limiting ----

    /**
     * At most `max` events per key within `windowMs`. Used to stop one address from filling the
     * screen with prompts. Memory is bounded: keys idle for a whole window are dropped once the map
     * grows, and past MAX_KEYS new keys are refused (an attacker cycling addresses cannot grow it).
     */
    public static final class RateLimiter {
        private static final int MAX_KEYS = 256;
        private final int max;
        private final long windowMs;
        private final Map<String, long[]> recent = new HashMap<>();

        public RateLimiter(int max, long windowMs) {
            this.max = max;
            this.windowMs = windowMs;
        }

        public synchronized boolean tryAcquire(String key, long now) {
            if (key == null) key = "";
            long[] times = recent.get(key);
            if (times == null) {
                if (recent.size() >= MAX_KEYS) prune(now);
                if (recent.size() >= MAX_KEYS) return false;
                times = new long[max];
                java.util.Arrays.fill(times, Long.MIN_VALUE);
                recent.put(key, times);
            }
            // times is a ring of the last `max` events; the oldest decides.
            int oldest = 0;
            for (int i = 1; i < times.length; i++) if (times[i] < times[oldest]) oldest = i;
            if (times[oldest] != Long.MIN_VALUE && now - times[oldest] < windowMs) return false;
            times[oldest] = now;
            return true;
        }

        private void prune(long now) {
            Iterator<Map.Entry<String, long[]>> it = recent.entrySet().iterator();
            while (it.hasNext()) {
                long newest = Long.MIN_VALUE;
                for (long t : it.next().getValue()) newest = Math.max(newest, t);
                if (newest == Long.MIN_VALUE || now - newest >= windowMs) it.remove();
            }
        }
    }

    // ---- Pool times (mirrors latest_peer_time in core/pool.rs) ----

    /** The latest pairedAt / removedAt (ms) taken from a peer. A time far in the future would outrank
     *  every later change, so one bad clock or bad peer could keep a device in or out for good;
     *  anything past a day of clock skew counts as now + a day. */
    public static long latestPeerTime(long nowMs) {
        long day = 24L * 60 * 60 * 1000;
        return nowMs > Long.MAX_VALUE - day ? Long.MAX_VALUE : nowMs + day;
    }

    // ---- openExternal allow-list ----

    // Plain decimal numbers only: Double.parseDouble would also take "1e9", "0x1p3", "NaN" or "5d".
    private static final Pattern MAP_NUMBER = Pattern.compile("^-?\\d{1,3}(\\.\\d{1,15})?$");
    private static final Pattern MAP_ZOOM = Pattern.compile("^\\d{1,2}$");

    private static boolean mapNumber(String v, double limit) {
        if (v == null || v.length() > 20 || !MAP_NUMBER.matcher(v).matches()) return false;
        double n = Double.parseDouble(v);
        return Math.abs(n) <= limit;
    }

    private static boolean mapZoom(String v) {
        return v != null && MAP_ZOOM.matcher(v).matches() && Integer.parseInt(v) <= 19;
    }

    /**
     * "Open in Maps": https://www.openstreetmap.org/?mlat=LAT&mlon=LON[&zoom=Z][#map=Z/LAT/LON],
     * numbers only, each key once. Mirrors is_map_link in core/fs_transfer.rs, slightly stricter
     * (no percent-encoding, no exponent forms), so the web layer cannot use the link to open any
     * other page or carry other data.
     */
    public static boolean isMapLink(String url) {
        if (url == null || !url.startsWith("https://www.openstreetmap.org/")) return false;
        java.net.URI uri;
        try {
            uri = new java.net.URI(url);
        } catch (Exception e) {
            return false;
        }
        if (!"https".equals(uri.getScheme()) || !"www.openstreetmap.org".equals(uri.getHost())
                || uri.getPort() != -1 || uri.getRawUserInfo() != null || !"/".equals(uri.getRawPath())) return false;
        String query = uri.getRawQuery();
        if (query != null && !query.isEmpty()) {
            java.util.Set<String> seen = new java.util.HashSet<>();
            for (String pair : query.split("&", -1)) {
                int eq = pair.indexOf('=');
                String key = eq < 0 ? pair : pair.substring(0, eq);
                String value = eq < 0 ? "" : pair.substring(eq + 1);
                boolean valid;
                switch (key) {
                    case "mlat": case "lat": valid = mapNumber(value, 90); break;
                    case "mlon": case "lon": valid = mapNumber(value, 180); break;
                    case "zoom": valid = mapZoom(value); break;
                    default: valid = false;
                }
                if (!valid || !seen.add(key)) return false;
            }
        }
        String fragment = uri.getRawFragment();
        if (fragment == null) return url.indexOf('#') < 0;
        if (!fragment.startsWith("map=")) return false;
        String[] parts = fragment.substring(4).split("/", -1);
        return parts.length == 3 && mapZoom(parts[0]) && mapNumber(parts[1], 90) && mapNumber(parts[2], 180);
    }

    // ---- Pair request freshness (mirrors core/pairing.rs) ----

    /** How far a pair request's timestamp (Unix seconds) may be from this device's clock. The code
     *  both screens show is salted with it, so an old or far-future one would let a request be
     *  prepared long in advance. */
    public static final long PAIR_TIMESTAMP_WINDOW_SECONDS = 120;

    /** |timestamp - now| <= 120, without overflow for any long (Long.MIN_VALUE, milliseconds by mistake...). */
    public static boolean isFreshPairTimestamp(long timestamp, long nowSeconds) {
        if (nowSeconds < Long.MIN_VALUE + PAIR_TIMESTAMP_WINDOW_SECONDS
                || nowSeconds > Long.MAX_VALUE - PAIR_TIMESTAMP_WINDOW_SECONDS) return false;
        return timestamp >= nowSeconds - PAIR_TIMESTAMP_WINDOW_SECONDS
                && timestamp <= nowSeconds + PAIR_TIMESTAMP_WINDOW_SECONDS;
    }

    /**
     * Remembers which certificate used each fresh pair timestamp. A second requester reusing a
     * timestamp already taken by another certificate would get the same code salt, so it is
     * refused; the same certificate resending its pending request (its connection was replaced)
     * is let through. Entries that are no longer fresh are dropped, so memory stays small.
     */
    public static final class PairReplayGuard {
        private final Map<Long, String> seen = new HashMap<>();

        public synchronized boolean admit(String fingerprint, long timestamp, long nowSeconds) {
            Iterator<Map.Entry<Long, String>> it = seen.entrySet().iterator();
            while (it.hasNext()) {
                if (!isFreshPairTimestamp(it.next().getKey(), nowSeconds)) it.remove();
            }
            String previous = seen.get(timestamp);
            if (previous != null) return previous.equals(fingerprint);
            seen.put(timestamp, fingerprint);
            return true;
        }
    }

    // ---- File server paths ----

    /** Whether canonicalPath is root itself or inside it. Both must already be canonical; a plain
     *  prefix test would let "/sdcard/Link2" pass for root "/sdcard/Link". */
    public static boolean isWithinRoot(String canonicalPath, String canonicalRoot) {
        if (canonicalPath == null || canonicalRoot == null || canonicalRoot.isEmpty()) return false;
        if (canonicalPath.equals(canonicalRoot)) return true;
        String prefix = canonicalRoot.endsWith("/") ? canonicalRoot : canonicalRoot + "/";
        return canonicalPath.startsWith(prefix);
    }
}
