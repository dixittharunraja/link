package in.rodix.link;

import in.rodix.link.crypto.LinkKeyWrap;

// TLS identity: a self-signed certificate (valid 10 years) generated once per device and reused.
// Java counterpart of the certificate code in core/identity.rs. Uses Bouncy Castle because
// Android's java.security can parse certificates but not build them.

import android.content.Context;

import org.bouncycastle.asn1.x500.X500Name;
import org.bouncycastle.cert.X509v3CertificateBuilder;
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter;
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder;
import org.bouncycastle.operator.ContentSigner;
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder;

import java.io.File;
import java.io.FileOutputStream;
import java.math.BigInteger;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Security;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Date;
import java.util.concurrent.TimeUnit;

public class LinkTls {
    static {
        Security.addProvider(new org.bouncycastle.jce.provider.BouncyCastleProvider());
    }

    public static class TlsIdentity {
        public final X509Certificate certificate;
        public final PrivateKey privateKey;

        TlsIdentity(X509Certificate certificate, PrivateKey privateKey) {
            this.certificate = certificate;
            this.privateKey = privateKey;
        }
    }

    private static File certFile(Context context) {
        return new File(context.getFilesDir(), "link-config/cert.der");
    }

    // Plaintext PKCS#8, as written by versions before the key was sealed; migrated and removed on start.
    private static File keyFile(Context context) {
        return new File(context.getFilesDir(), "link-config/key.der");
    }

    // The same PKCS#8 bytes sealed with a Keystore AES key (LinkKeyWrap).
    private static File sealedKeyFile(Context context) {
        return new File(context.getFilesDir(), "link-config/key.der.sealed");
    }

    private static final String WRAP_KEY_ALIAS = "link-tls-key-wrap";
    private static final Object LOCK = new Object();
    private static TlsIdentity cached;

    /**
     * The AES key that seals the TLS key, created once in the Android Keystore (non-exportable). The RSA key
     * itself is not moved into the Keystore: it must stay usable by every TLS server and client in the app as
     * a plain PrivateKey, and importing it would not make the existing copy disappear anyway. Sealing it at
     * rest keeps the same key, so the certificate, its fingerprint and every pairing stay as they are.
     */
    private static javax.crypto.SecretKey wrapKey() throws Exception {
        java.security.KeyStore keyStore = java.security.KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (!keyStore.containsAlias(WRAP_KEY_ALIAS)) {
            javax.crypto.KeyGenerator generator = javax.crypto.KeyGenerator.getInstance(android.security.keystore.KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new android.security.keystore.KeyGenParameterSpec.Builder(WRAP_KEY_ALIAS,
                    android.security.keystore.KeyProperties.PURPOSE_ENCRYPT | android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build());
            return generator.generateKey();
        }
        return (javax.crypto.SecretKey) keyStore.getKey(WRAP_KEY_ALIAS, null);
    }

    private static PrivateKey parseKey(byte[] pkcs8) throws Exception {
        return java.security.KeyFactory.getInstance("RSA").generatePrivate(new java.security.spec.PKCS8EncodedKeySpec(pkcs8));
    }

    /** Writes the key sealed (removing any plaintext copy once the sealed one reads back); plaintext only when
     *  the Keystore cannot be used, so the identity is never lost. */
    private static void storeKey(Context context, byte[] pkcs8) throws Exception {
        File sealedF = sealedKeyFile(context);
        File keyF = keyFile(context);
        try {
            javax.crypto.SecretKey wrap = wrapKey();
            byte[] sealed = LinkKeyWrap.seal(wrap, pkcs8);
            File tmp = new File(sealedF.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(sealed);
                out.getFD().sync();
            }
            if (!tmp.renameTo(sealedF)) throw new java.io.IOException("could not place the sealed key");
            byte[] check = LinkKeyWrap.open(wrap, java.nio.file.Files.readAllBytes(sealedF.toPath()));
            if (!java.util.Arrays.equals(check, pkcs8)) throw new java.io.IOException("the sealed key does not read back");
            if (keyF.exists() && !keyF.delete()) android.util.Log.w("LinkTls", "Could not remove the plaintext key");
        } catch (Exception e) {
            android.util.Log.w("LinkTls", "Could not seal the TLS key; keeping it in app storage", e);
            if (!keyF.exists()) {
                try (FileOutputStream out = new FileOutputStream(keyF)) {
                    out.write(pkcs8);
                }
            }
            sealedF.delete();
        }
    }

    public static TlsIdentity loadOrCreate(Context context, String deviceId) {
        synchronized (LOCK) {
            if (cached != null) return cached;
            cached = loadOrCreateLocked(context, deviceId);
            return cached;
        }
    }

    private static TlsIdentity loadOrCreateLocked(Context context, String deviceId) {
        File certF = certFile(context);
        File keyF = keyFile(context);
        File sealedF = sealedKeyFile(context);

        try {
            if (certF.exists() && (sealedF.exists() || keyF.exists())) {
                CertificateFactory cf = CertificateFactory.getInstance("X.509");
                X509Certificate cert;
                try (java.io.FileInputStream in = new java.io.FileInputStream(certF)) {
                    cert = (X509Certificate) cf.generateCertificate(in);
                }
                byte[] pkcs8 = null;
                if (sealedF.exists()) {
                    try {
                        pkcs8 = LinkKeyWrap.open(wrapKey(), java.nio.file.Files.readAllBytes(sealedF.toPath()));
                    } catch (Exception e) {
                        android.util.Log.e("LinkTls", "Could not unseal the TLS key", e);
                    }
                }
                if (pkcs8 == null && keyF.exists()) {
                    // An older version's plaintext key (or a migration that did not finish): sealed now.
                    pkcs8 = java.nio.file.Files.readAllBytes(keyF.toPath());
                    PrivateKey key = parseKey(pkcs8);
                    storeKey(context, pkcs8);
                    return new TlsIdentity(cert, key);
                }
                if (pkcs8 != null) return new TlsIdentity(cert, parseKey(pkcs8));
            }
        } catch (Exception e) {
            // Corrupt or unreadable: regenerate below. Paired devices pinned the old certificate.
            android.util.Log.e("LinkTls", "Could not load the TLS identity; generating a new one", e);
        }

        try {
            TlsIdentity generated = generate(deviceId);
            certF.getParentFile().mkdirs();
            try (FileOutputStream out = new FileOutputStream(certF)) {
                out.write(generated.certificate.getEncoded());
            }
            storeKey(context, generated.privateKey.getEncoded());
            return generated;
        } catch (Exception e) {
            throw new RuntimeException("Failed to generate TLS identity", e);
        }
    }

    static TlsIdentity generate(String deviceId) throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
        kpg.initialize(2048);
        KeyPair keyPair = kpg.generateKeyPair();

        long now = System.currentTimeMillis();
        Date notBefore = new Date(now);
        Date notAfter = new Date(now + TimeUnit.DAYS.toMillis(3650));

        X500Name subject = new X500Name("CN=" + deviceId);
        X509v3CertificateBuilder builder = new JcaX509v3CertificateBuilder(
                subject,
                BigInteger.valueOf(now),
                notBefore,
                notAfter,
                subject,
                keyPair.getPublic());

        ContentSigner signer = new JcaContentSignerBuilder("SHA256withRSA").build(keyPair.getPrivate());
        X509Certificate cert = new JcaX509CertificateConverter().getCertificate(builder.build(signer));

        return new TlsIdentity(cert, keyPair.getPrivate());
    }

    /** SHA-256 fingerprint of a certificate as hex; matches compute_cert_fingerprint() in core/identity.rs. */
    public static String fingerprint(X509Certificate cert) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] hash = digest.digest(cert.getEncoded());
        StringBuilder sb = new StringBuilder();
        for (byte b : hash) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
