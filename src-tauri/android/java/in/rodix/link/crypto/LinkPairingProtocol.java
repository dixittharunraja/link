package in.rodix.link.crypto;

// Pairing v2: commit-reveal with a nonce from each side. Must match core/pairing.rs (OutgoingPair,
// IncomingPair, compute_verification_code_v2) byte for byte; both sides check the same fixed vectors
// (core/tests/pairing.rs, LinkPairingProtocolTest.java).
//
// With v1 the requester alone picked the salt of the code after it had seen both keys. In v2 each side
// adds 32 random bytes and the requester commits to its own before it sees the responder's, so neither
// side (nor a device in the middle) can steer the code: the middle gets one guess per pairing.
//
//   1. requester -> { pair: true, timestamp, v: 2, commit: hex(SHA-256("link.pair.v2 commit" || N_r)), token? }
//   2. responder -> { pairNonce: hex(N_s) }     (after the rate limit, freshness and QR checks; no prompt yet)
//   3. requester -> { pairReveal: hex(N_r) }    (then shows the code)
//   4. responder checks the commitment ({ pair: false } on a mismatch), then prompts with the code
//   5. accept { pair: true } / refuse { pair: false } as before
//
// A request without v: 2 is refused with { pair: false, error: "version" }. Pure Java (no Android or
// org.json types), so the JVM unit tests run it as is; LinkPairingHandler builds the packets.

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Locale;

public final class LinkPairingProtocol {
    private LinkPairingProtocol() {}

    public static final int VERSION = 2;
    public static final String ERROR_VERSION = "version";
    public static final String VERSION_MISMATCH_MESSAGE =
            "The other device runs a different version of Link. Update Link on both devices, then pair again.";
    /** How long the requester waits for the responder's nonce (an older Link never sends one). */
    public static final long NONCE_TIMEOUT_MS = 10_000;
    /** How long the responder waits for the reveal after sending its nonce. */
    public static final long REVEAL_TIMEOUT_MS = 30_000;

    private static final byte[] COMMIT_LABEL = "link.pair.v2 commit".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] CODE_LABEL = "link.pair.v2 code".getBytes(StandardCharsets.US_ASCII);
    private static final SecureRandom RANDOM = new SecureRandom();

    /** Why a step was refused. */
    public enum Refusal { VERSION_MISMATCH, MALFORMED, WRONG_REVEAL, EXPIRED, OUT_OF_ORDER }

    /** Thrown by a step that is refused; nothing in the state changes. */
    public static final class RefusedException extends Exception {
        public final Refusal reason;

        RefusedException(Refusal reason) {
            super(reason.name());
            this.reason = reason;
        }
    }

    public static byte[] randomNonce() {
        byte[] nonce = new byte[32];
        RANDOM.nextBytes(nonce);
        return nonce;
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    public static byte[] commitmentBytes(byte[] requesterNonce) {
        MessageDigest digest = sha256();
        digest.update(COMMIT_LABEL);
        digest.update(requesterNonce);
        return digest.digest();
    }

    /** The requester's commitment to its nonce, lowercase hex. */
    public static String commitment(byte[] requesterNonce) {
        return toHex(commitmentBytes(requesterNonce));
    }

    /**
     * First 8 uppercase hex chars of SHA-256("link.pair.v2 code" || u32be(len Kmax) || Kmax || u32be(len Kmin)
     * || Kmin || u64be(timestamp) || N_requester || N_responder); keys are SubjectPublicKeyInfo DER, ordered
     * as unsigned bytes with a shorter prefix lower.
     */
    public static String code(byte[] keyA, byte[] keyB, long timestamp, byte[] requesterNonce, byte[] responderNonce) {
        byte[] max = keyA;
        byte[] min = keyB;
        if (compareUnsigned(keyA, keyB) < 0) {
            max = keyB;
            min = keyA;
        }
        MessageDigest digest = sha256();
        digest.update(CODE_LABEL);
        digest.update(u32(max.length));
        digest.update(max);
        digest.update(u32(min.length));
        digest.update(min);
        digest.update(u64(timestamp));
        digest.update(requesterNonce);
        digest.update(responderNonce);
        return toHex(digest.digest()).substring(0, 8).toUpperCase(Locale.ROOT);
    }

    /** Exactly 64 hex digits (either case) as 32 bytes, else null. */
    public static byte[] parseHex32(String text) {
        if (text == null || text.length() != 64) return null;
        byte[] out = new byte[32];
        for (int i = 0; i < 32; i++) {
            int hi = Character.digit(text.charAt(2 * i), 16);
            int lo = Character.digit(text.charAt(2 * i + 1), 16);
            if (hi < 0 || lo < 0) return null;
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }

    public static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    public static int compareUnsigned(byte[] a, byte[] b) {
        int len = Math.min(a.length, b.length);
        for (int i = 0; i < len; i++) {
            int cmp = Integer.compare(a[i] & 0xff, b[i] & 0xff);
            if (cmp != 0) return cmp;
        }
        return Integer.compare(a.length, b.length);
    }

    private static byte[] u32(int v) {
        return new byte[] { (byte) (v >>> 24), (byte) (v >>> 16), (byte) (v >>> 8), (byte) v };
    }

    private static byte[] u64(long v) {
        byte[] out = new byte[8];
        for (int i = 7; i >= 0; i--) {
            out[i] = (byte) v;
            v >>>= 8;
        }
        return out;
    }

    /** The pair request this device sent and has not seen through yet. */
    public static final class Outgoing {
        public final long timestamp;
        private final byte[] nonce;
        private final long startedMs;
        private byte[] responderNonce;

        public Outgoing(long timestamp, byte[] nonce, long nowMs) {
            this.timestamp = timestamp;
            this.nonce = nonce.clone();
            this.startedMs = nowMs;
        }

        public String commitment() {
            return LinkPairingProtocol.commitment(nonce);
        }

        public boolean isRevealed() {
            return responderNonce != null;
        }

        public boolean nonceOverdue(long nowMs) {
            return !isRevealed() && nowMs - startedMs > NONCE_TIMEOUT_MS;
        }

        /** The nonce to reveal (step 3), only once the responder's is in. */
        public String revealHex() {
            return isRevealed() ? toHex(nonce) : null;
        }

        /** Step 2 arrived: returns the code. Only the first nonce is taken, so the code cannot change once shown. */
        public String onNonce(String responderNonceHex, byte[] myKey, byte[] peerKey, long nowMs) throws RefusedException {
            if (responderNonce != null) throw new RefusedException(Refusal.OUT_OF_ORDER);
            if (nonceOverdue(nowMs)) throw new RefusedException(Refusal.EXPIRED);
            byte[] parsed = parseHex32(responderNonceHex);
            if (parsed == null) throw new RefusedException(Refusal.MALFORMED);
            responderNonce = parsed;
            return code(myKey, peerKey, timestamp, nonce, responderNonce);
        }
    }

    /** A pair request this device received and has not answered yet. */
    public static final class Incoming {
        public final long timestamp;
        private final byte[] commit;
        private final byte[] nonce;
        private final long startedMs;
        private byte[] requesterNonce;

        private Incoming(long timestamp, byte[] commit, byte[] nonce, long nowMs) {
            this.timestamp = timestamp;
            this.commit = commit;
            this.nonce = nonce.clone();
            this.startedMs = nowMs;
        }

        /** Whether a request with these fields is v2. Checked before anything is spent on it. */
        public static boolean speaksV2(Object version) {
            // A whole number only, as core/pairing.rs requires (as_u64): 2.0 or "2" is not v2, whichever JSON
            // library parsed it (a decimal may arrive as Double or BigDecimal).
            boolean whole = version instanceof Integer || version instanceof Long || version instanceof Short
                    || version instanceof Byte || version instanceof java.math.BigInteger;
            return whole && ((Number) version).longValue() == VERSION;
        }

        /** Step 1 arrived (after the rate limit, freshness and QR checks). */
        public static Incoming fromRequest(Object version, String commitHex, long timestamp, byte[] nonce, long nowMs) throws RefusedException {
            if (!speaksV2(version)) throw new RefusedException(Refusal.VERSION_MISMATCH);
            byte[] commit = parseHex32(commitHex);
            if (commit == null) throw new RefusedException(Refusal.MALFORMED);
            return new Incoming(timestamp, commit, nonce, nowMs);
        }

        /** Whether a request repeats this one (resent on a connection that replaced the first). */
        public boolean isSameRequest(String commitHex, long otherTimestamp) {
            byte[] other = parseHex32(commitHex);
            return other != null && otherTimestamp == timestamp && MessageDigest.isEqual(other, commit);
        }

        public String nonceHex() {
            return toHex(nonce);
        }

        public boolean isRevealed() {
            return requesterNonce != null;
        }

        public boolean revealOverdue(long nowMs) {
            return !isRevealed() && nowMs - startedMs > REVEAL_TIMEOUT_MS;
        }

        /** Step 3 arrived: checks the reveal against the commitment (constant time) and returns the code. */
        public String onReveal(String requesterNonceHex, byte[] myKey, byte[] peerKey, long nowMs) throws RefusedException {
            if (requesterNonce != null) throw new RefusedException(Refusal.OUT_OF_ORDER);
            if (revealOverdue(nowMs)) throw new RefusedException(Refusal.EXPIRED);
            byte[] parsed = parseHex32(requesterNonceHex);
            if (parsed == null) throw new RefusedException(Refusal.MALFORMED);
            if (!MessageDigest.isEqual(commitmentBytes(parsed), commit)) throw new RefusedException(Refusal.WRONG_REVEAL);
            requesterNonce = parsed;
            return code(myKey, peerKey, timestamp, requesterNonce, nonce);
        }
    }
}
