package in.rodix.link.crypto;

// Sealing for the UDP input relay (LinkInputRelay), the Java twin of core/input_crypto.rs. Every
// datagram is encrypted and authenticated with ChaCha20-Poly1305 under a key derived from the
// session's input token, the secret the receiver handed the sender over an authenticated TLS channel
// ("link.input.token" for a paired device, "inputToken" in a guest's or controller's "admitted"
// message). The token never goes on the UDP wire. Each receiver issues its own token, so the two
// directions use different keys.
//
//   key    = HKDF-SHA256(salt = "link.input.v1", ikm = UTF-8 token, info = "link.input.v1 key", 32 bytes)
//   key id = HKDF-SHA256(same salt and ikm,          info = "link.input.v1 id", 8 bytes)
//   datagram = 0x01 | key id (8) | counter (u64 big-endian) | ciphertext | tag (16)
//   nonce    = 4 zero bytes | counter (u64 big-endian)
//   AAD      = the first 17 bytes
//
// Plain Java only (javax.crypto), so the JVM unit tests check it against the spec's vectors.

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicLong;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

public final class LinkInputCrypto {
    private LinkInputCrypto() {}

    public static final byte VERSION = 0x01;
    public static final int HEADER_LEN = 1 + 8 + 8;
    public static final int TAG_LEN = 16;
    /** Shortest datagram that can carry a line: header, one byte, tag. */
    public static final int MIN_LEN = HEADER_LEN + 1 + TAG_LEN;
    public static final int REPLAY_WINDOW = 64;
    private static final byte[] SALT = "link.input.v1".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] INFO_KEY = "link.input.v1 key".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] INFO_ID = "link.input.v1 id".getBytes(StandardCharsets.US_ASCII);
    // Android (Conscrypt) names the AEAD "ChaCha20/Poly1305/NoPadding"; a desktop JVM, where the
    // unit tests run, calls the same RFC 8439 cipher "ChaCha20-Poly1305".
    private static final String AEAD = "ChaCha20/Poly1305/NoPadding";
    private static final String AEAD_JVM = "ChaCha20-Poly1305";

    private static Cipher newCipher() throws Exception {
        try {
            return Cipher.getInstance(AEAD);
        } catch (java.security.NoSuchAlgorithmException e) {
            return Cipher.getInstance(AEAD_JVM);
        }
    }

    /** The key and key id derived from one token. Immutable; safe to share between threads. */
    public static final class Key {
        public final String token;
        public final byte[] key;
        public final byte[] id;

        public Key(String token, byte[] key, byte[] id) {
            this.token = token;
            this.key = key;
            this.id = id;
        }
    }

    public static Key derive(String token) {
        try {
            byte[] ikm = token.getBytes(StandardCharsets.UTF_8);
            byte[] prk = hmac(SALT, ikm);
            // One HMAC block (T(1)) covers both lengths, so the expand step is a single HMAC each.
            byte[] key = Arrays.copyOf(hmac(prk, concat(INFO_KEY, new byte[]{1})), 32);
            byte[] id = Arrays.copyOf(hmac(prk, concat(INFO_ID, new byte[]{1})), 8);
            return new Key(token, key, id);
        } catch (Exception e) {
            throw new IllegalStateException("HKDF-SHA256 unavailable", e);
        }
    }

    private static byte[] hmac(byte[] key, byte[] data) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }

    private static byte[] concat(byte[] a, byte[] b) {
        byte[] out = Arrays.copyOf(a, a.length + b.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }

    private static void putLong(byte[] out, int at, long value) {
        for (int i = 7; i >= 0; i--) {
            out[at + i] = (byte) value;
            value >>>= 8;
        }
    }

    private static long getLong(byte[] in, int at) {
        long value = 0;
        for (int i = 0; i < 8; i++) value = (value << 8) | (in[at + i] & 0xff);
        return value;
    }

    private static byte[] nonce(long counter) {
        byte[] nonce = new byte[12];
        putLong(nonce, 4, counter);
        return nonce;
    }

    /** One datagram carrying `line` under `counter` (unsigned; never 0, never reused with this key). */
    public static byte[] seal(Key key, long counter, String line) {
        if (counter == 0) throw new IllegalArgumentException("counter 0 is never sent");
        try {
            byte[] header = new byte[HEADER_LEN];
            header[0] = VERSION;
            System.arraycopy(key.id, 0, header, 1, 8);
            putLong(header, 9, counter);
            Cipher cipher = newCipher();
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key.key, "ChaCha20"), new IvParameterSpec(nonce(counter)));
            cipher.updateAAD(header);
            byte[] sealed = cipher.doFinal(line.getBytes(StandardCharsets.UTF_8));
            return concat(header, sealed);
        } catch (Exception e) {
            throw new IllegalStateException("ChaCha20-Poly1305 unavailable", e);
        }
    }

    /** The key id a datagram names, or null when it is not a version-1 sealed datagram at all. */
    public static byte[] keyIdOf(byte[] datagram, int length) {
        if (datagram == null || length < MIN_LEN || length > datagram.length || datagram[0] != VERSION) return null;
        return Arrays.copyOfRange(datagram, 1, 9);
    }

    /** A datagram that opened: its counter and line. Replays are checked separately (ReplayWindow). */
    public static final class Opened {
        public final long counter;
        public final String line;

        public Opened(long counter, String line) {
            this.counter = counter;
            this.line = line;
        }
    }

    /** Opens a datagram sealed with `key`, or returns null (wrong version or key, too short, altered,
     *  counter 0, not UTF-8). */
    public static Opened open(Key key, byte[] datagram, int length) {
        byte[] id = keyIdOf(datagram, length);
        if (id == null || !MessageDigest.isEqual(id, key.id)) return null;
        long counter = getLong(datagram, 9);
        if (counter == 0) return null;
        try {
            Cipher cipher = newCipher();
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key.key, "ChaCha20"), new IvParameterSpec(nonce(counter)));
            cipher.updateAAD(datagram, 0, HEADER_LEN);
            byte[] plain = cipher.doFinal(datagram, HEADER_LEN, length - HEADER_LEN);
            // Strict UTF-8: a malformed line is refused, as Rust's String::from_utf8 does.
            String line = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                    .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                    .decode(java.nio.ByteBuffer.wrap(plain)).toString();
            return new Opened(counter, line);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Which counters a receiver has taken under one key: the highest so far and, as bits, which of
     * the REPLAY_WINDOW below it (bit i = highest - i). Counters are unsigned 64-bit values.
     */
    public static final class ReplayWindow {
        private long highest = 0;
        private long seen = 0;

        /** Whether `counter` is new; records it when it is. Call only for a datagram that opened. */
        public synchronized boolean accept(long counter) {
            if (counter == 0) return false;
            if (Long.compareUnsigned(counter, highest) > 0) {
                long shift = counter - highest; // unsigned difference, > 0
                seen = (Long.compareUnsigned(shift, REPLAY_WINDOW) >= 0) ? 0 : seen << shift;
                seen |= 1;
                highest = counter;
                return true;
            }
            long back = highest - counter;
            if (Long.compareUnsigned(back, REPLAY_WINDOW) >= 0) return false;
            long bit = 1L << back;
            if ((seen & bit) != 0) return false;
            seen |= bit;
            return true;
        }
    }

    /** Seals lines under one token, numbering them 1, 2, 3... Threads share it safely. */
    public static final class Sealer {
        public final Key key;
        // The last counter used (unsigned). -1 (2^64-1) is the last one there is: then it stops.
        private final AtomicLong last = new AtomicLong(0);

        public Sealer(String token) {
            this.key = derive(token);
        }

        /** The next datagram, or null once the counter is used up (never in practice). */
        public byte[] seal(String line) {
            long previous = last.getAndUpdate(c -> c == -1L ? -1L : c + 1);
            if (previous == -1L) return null;
            return LinkInputCrypto.seal(key, previous + 1, line);
        }
    }
}
