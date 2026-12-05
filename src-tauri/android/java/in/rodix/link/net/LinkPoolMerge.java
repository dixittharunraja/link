package in.rodix.link.net;

// The rules LinkPoolSync applies to a received pool list (the Java side of learn() in core/pool.rs),
// on plain Java types so local JVM tests can pin them: org.json and android.* are only stubs off a
// device. Nothing here touches the trust store; the caller asks it through Lookup, in the same
// order pool.rs does, and applies the Decision itself.

import java.util.function.LongSupplier;
import java.util.function.Predicate;
import java.util.function.Supplier;

public final class LinkPoolMerge {
    private LinkPoolMerge() {}

    public static final String PEM_BEGIN = "-----BEGIN CERTIFICATE-----";
    public static final String PEM_END = "-----END CERTIFICATE-----";

    /** What this device's trust store knows of a device. Asked lazily: each answer is a store read. */
    public interface Lookup {
        public boolean isPaired(String deviceId);

        public Long locallyRemovedAt(String deviceId);

        public Long removedAt(String deviceId);
    }

    public enum Action {
        /** Not for this device to act on (malformed, itself, removed here, nothing new). */
        SKIP,
        /** Already a member: only its address may change, never its certificate. */
        REFRESH_IP,
        /** Removed here after the sender paired it: the sender missed the removal and is told. */
        TELL_SENDER_REMOVED,
        /** A member this device has not heard of: trust it, if its certificate reads. */
        LEARN
    }

    public static final class Decision {
        public static final Decision SKIP = new Decision(Action.SKIP, "", 0, 0);

        public final Action action;
        /** The address to store; empty when none is known. */
        public final String ip;
        /** The listed pairing time, clamped (LEARN and TELL_SENDER_REMOVED only). */
        public final long pairedAt;
        /** The removal time to tell the sender (TELL_SENDER_REMOVED only). */
        public final long removedAt;

        public Decision(Action action, String ip, long pairedAt, long removedAt) {
            this.action = action;
            this.ip = ip;
            this.pairedAt = pairedAt;
            this.removedAt = removedAt;
        }
    }

    private static final String MAPPED_V4_PREFIX = "::ffff:";

    /**
     * The host part of an address as sockets and peers write it, with any port and IPv4-mapped
     * prefix dropped. Null stays null. IPv4 results are what the old one-line split gave, so stored
     * addresses and blocklist entries do not change; IPv6 used to be cut at its first colon
     * ("fe80::1" became "fe80"), which matched unrelated devices. Accepted forms:
     *   1.2.3.4, 1.2.3.4:5555, /1.2.3.4:5555, ::ffff:1.2.3.4[:port],
     *   fe80::1, fe80::1%wlan0, [fe80::1%wlan0]:5555, [2001:db8::1]
     * A zone id is kept: a link-local address cannot be reached without it.
     */
    public static String bareIp(String remoteAddress) {
        if (remoteAddress == null) return null;
        String a = remoteAddress.trim();
        // InetSocketAddress.toString() puts a "/" before the literal (and the hostname, if any, before it).
        int slash = a.lastIndexOf('/');
        if (slash >= 0) a = a.substring(slash + 1);
        if (a.startsWith("[")) {
            int close = a.indexOf(']');
            a = close > 0 ? a.substring(1, close) : a.substring(1);
            return unmapV4(a);
        }
        int firstColon = a.indexOf(':');
        if (firstColon < 0) return a;
        if (firstColon == a.lastIndexOf(':')) return a.substring(0, firstColon); // host:port
        // Two or more colons and no brackets: an IPv6 literal, which cannot carry a port unbracketed,
        // except the mapped form with a port tacked on, which the old code also accepted.
        String unmapped = unmapV4(a);
        if (!unmapped.equals(a)) {
            int colon = unmapped.indexOf(':');
            return colon >= 0 ? unmapped.substring(0, colon) : unmapped;
        }
        return a;
    }

    private static String unmapV4(String a) {
        if (a.regionMatches(true, 0, MAPPED_V4_PREFIX, 0, MAPPED_V4_PREFIX.length())) {
            String rest = a.substring(MAPPED_V4_PREFIX.length());
            // Only a dotted IPv4 tail is a mapped address; "::ffff:abcd" is plain IPv6.
            if (rest.indexOf('.') > 0) return rest;
        }
        return a;
    }

    /**
     * The DER bytes of a listed certificate, or null when the PEM does not hold one that parses.
     * Mirrors compute_cert_fingerprint() returning "" in core/pool.rs learn(): such an entry is
     * skipped on its own, and the rest of the list (later members, removals, re-broadcast) still
     * applies. Before, one bad entry threw out of the whole merge.
     */
    public static byte[] certDer(String certPem) {
        if (certPem == null || certPem.isEmpty()) return null;
        try {
            byte[] der = java.util.Base64.getDecoder().decode(pemBody(certPem));
            if (der.length == 0) return null;
            java.security.cert.CertificateFactory.getInstance("X.509")
                    .generateCertificate(new java.io.ByteArrayInputStream(der));
            return der;
        } catch (Exception e) {
            // Not base64, or not a certificate: the caller skips this entry.
            return null;
        }
    }

    /** A time from a peer, capped: a far-future time would outrank every later pairing or removal. */
    public static long clampPeerTime(long peerTime, long latest) {
        return Math.min(peerTime, latest);
    }

    /** Whether a listed removal may be applied. Nobody removes this device, or the one vouching, from this
     *  device's own pool; a malformed id is skipped so a peer cannot fill the removal list with junk. */
    public static boolean removalApplies(String deviceId, String myId, String senderId, Predicate<String> validId) {
        return validId.test(deviceId) && !deviceId.equals(myId) && !deviceId.equals(senderId);
    }

    /**
     * What to do with one entry of a received trustList.
     *
     * @param listedIp       the entry's lastKnownIp ("" when absent)
     * @param listedPairedAt the entry's pairedAt (0 when absent)
     * @param senderIp       the address the list arrived from, or null
     * @param latest         the latest peer time accepted; read only for a device not yet paired
     */
    public static Decision decideEntry(String deviceId, String listedIp, long listedPairedAt, String myId,
                                String senderId, String senderIp, Predicate<String> validId,
                                LongSupplier latest, Lookup pool) {
        return decideEntry(deviceId, listedIp, listedPairedAt, myId, senderId, senderIp, validId,
                id -> false, latest, pool);
    }

    /** As above, with the user's blocklist: a blocked device is never learned or refreshed from a
     *  peer's list, whoever vouches for it (the blocked callback of learn() in core/pool.rs). */
    public static Decision decideEntry(String deviceId, String listedIp, long listedPairedAt, String myId,
                                String senderId, String senderIp, Predicate<String> validId,
                                Predicate<String> blocked, LongSupplier latest, Lookup pool) {
        // A vouched-for id becomes a trust-store and permission key, so it must look like a real one
        // (and never like a reserved guest stand-in id).
        if (!validId.test(deviceId) || deviceId.equals(myId)) return Decision.SKIP;
        if (blocked.test(deviceId)) return Decision.SKIP;

        // The sender's own entry carries no address: it is the one the list came from.
        String ip = listedIp;
        if (ip.isEmpty() && deviceId.equals(senderId) && senderIp != null) ip = senderIp;

        if (pool.isPaired(deviceId)) {
            return ip.isEmpty() ? Decision.SKIP : new Decision(Action.REFRESH_IP, ip, 0, 0);
        }
        long pairedAt = clampPeerTime(listedPairedAt, latest.getAsLong());
        // Let go of here on this device's own account: only a newer pairing brings it back, and the
        // sender is not told to drop it (it may still belong in the pool).
        Long localAt = pool.locallyRemovedAt(deviceId);
        if (localAt != null && pairedAt <= localAt) return Decision.SKIP;
        Long removedAt = pool.removedAt(deviceId);
        if (removedAt != null && pairedAt <= removedAt) {
            // The sender lists itself only when it is the device removed; it learns that elsewhere.
            if (deviceId.equals(senderId)) return Decision.SKIP;
            return new Decision(Action.TELL_SENDER_REMOVED, ip, pairedAt, removedAt);
        }
        return new Decision(Action.LEARN, ip, pairedAt, 0);
    }

    /** The base64 body of a PEM certificate, markers and every whitespace removed. */
    public static String pemBody(String certPem) {
        return certPem.replace(PEM_BEGIN, "").replace(PEM_END, "").replaceAll("\\s", "");
    }

    /** A PEM block around base64 that already ends in a newline (android.util.Base64.DEFAULT does). */
    public static String wrapPem(String base64WithTrailingNewline) {
        return PEM_BEGIN + "\n" + base64WithTrailingNewline + PEM_END;
    }

    /** The address a pool list gives for a member: the stored one, else that of its live connection. */
    public static String listedIp(String storedIp, Supplier<String> liveIp) {
        String ip = storedIp;
        if (ip == null || ip.isEmpty()) {
            ip = liveIp.get();
        }
        // A loopback address (an internet tunnel's) means nothing to another device.
        if (ip != null && (ip.startsWith("127.") || ip.equals("::1"))) ip = "";
        return ip != null ? ip : "";
    }
}
