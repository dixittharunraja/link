package in.rodix.link.crypto;

// Sealing the TLS private key at rest (KeystoreKeyProtection, for the Rust core): AES-256-GCM under a key that lives in the Android
// Keystore and cannot be exported, so a copy of the app's files (a rooted backup, a forensic image)
// does not yield the device's identity key. Pure Java (javax.crypto only), so the JVM unit tests
// run it with a software key; KeystoreKeyProtection supplies the Keystore key.
//
// Layout: version (1 byte, 1) | IV length (1 byte) | IV | ciphertext || 16-byte tag. AAD is
// "link.tls.key.v1", so a blob sealed for something else does not open here.

import java.nio.charset.StandardCharsets;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class LinkKeyWrap {
    private LinkKeyWrap() {}

    private static final byte VERSION = 1;
    private static final byte[] AAD = "link.tls.key.v1".getBytes(StandardCharsets.US_ASCII);

    /** Seals \`plain\`. The IV is chosen by the cipher (the Android Keystore insists on that). */
    public static byte[] seal(SecretKey key, byte[] plain) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(AAD);
        byte[] body = cipher.doFinal(plain);
        byte[] iv = cipher.getIV();
        byte[] out = new byte[2 + iv.length + body.length];
        out[0] = VERSION;
        out[1] = (byte) iv.length;
        System.arraycopy(iv, 0, out, 2, iv.length);
        System.arraycopy(body, 0, out, 2 + iv.length, body.length);
        return out;
    }

    /** Opens what seal produced; throws on a wrong key, a changed byte or another format. */
    public static byte[] open(SecretKey key, byte[] sealed) throws Exception {
        if (sealed.length < 2 + 12 + 16 || sealed[0] != VERSION) throw new IllegalArgumentException("not a sealed key");
        int ivLength = sealed[1] & 0xff;
        if (ivLength < 12 || 2 + ivLength + 16 > sealed.length) throw new IllegalArgumentException("not a sealed key");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, sealed, 2, ivLength));
        cipher.updateAAD(AAD);
        return cipher.doFinal(sealed, 2 + ivLength, sealed.length - 2 - ivLength);
    }
}
