package in.rodix.link;

import in.rodix.link.security.LinkStreamTokens;

import java.net.Socket;
import java.security.PrivateKey;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Collection;
import java.util.Locale;
import java.util.function.Supplier;

import javax.net.ssl.KeyManager;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509ExtendedTrustManager;

// Every TLS context in the app comes from here, and its trust manager decides during the handshake,
// before a byte of application data moves. Link's certificates are self-signed and pinned by their
// SHA-256 fingerprint (LinkTls.fingerprint, compute_cert_fingerprint() in core/identity.rs), so the
// check is the fingerprint, not a CA chain. Each connection names its policy:
//  - exact(fp): dialling a paired device, a payload or file server it announced, or the host a
//    scanned QR named. Any other certificate fails the handshake.
//  - trusted(...): a server only paired devices may use (the file server). The handshake fails for a
//    certificate that is not in the trust store.
//  - presented(): a certificate is required, but who holds it is decided afterwards: pairing binds a
//    new key to a code both screens show, guest tools admit a key with an on-screen PIN, and the main
//    channel binds the claimed device id to the pinned key (LinkPeerSession). No certificate, or an
//    empty chain, still fails.
public final class LinkPinning {
    private LinkPinning() {}

    /** Which leaf certificates a connection accepts. */
    public interface Policy {
        boolean accepts(String fingerprint);
    }

    private static final Policy PRESENTED = fp -> true;

    public static Policy presented() {
        return PRESENTED;
    }

    public static Policy exact(String fingerprint) {
        if (fingerprint == null || fingerprint.isEmpty()) throw new IllegalArgumentException("no fingerprint to pin");
        final String want = fingerprint.toLowerCase(Locale.ROOT);
        return fp -> LinkStreamTokens.constantTimeEquals(want, fp);
    }

    /** Accepts the fingerprints the supplier returns at handshake time (read fresh, so a device paired
     *  after the server started is let in and one removed is not). */
    public static Policy trusted(Supplier<Collection<String>> fingerprints) {
        return fp -> {
            Collection<String> known = fingerprints.get();
            if (known == null) return false;
            for (String k : known) {
                if (k != null && LinkStreamTokens.constantTimeEquals(k.toLowerCase(Locale.ROOT), fp)) return true;
            }
            return false;
        };
    }

    /** Thrown inside the handshake when a certificate is not the pinned one. */
    public static final class PinMismatchException extends CertificateException {
        PinMismatchException(String message) {
            super(message);
        }
    }

    /** True when a failed connect was caused by a certificate that did not match its pin. */
    public static boolean isPinMismatch(Throwable error) {
        for (Throwable t = error; t != null; t = t.getCause()) {
            if (t instanceof PinMismatchException) return true;
        }
        return false;
    }

    /** The trust manager behind every context: checks the leaf's fingerprint against the policy.
     *  Custom on purpose: Link's peers are self-signed and pinned, so the platform's CA validation
     *  does not apply; every path below refuses a missing, unreadable or unpinned certificate. */
    @android.annotation.SuppressLint("CustomX509TrustManager")
    static final class PinningTrustManager extends X509ExtendedTrustManager {
        private final Policy policy;

        PinningTrustManager(Policy policy) {
            this.policy = policy;
        }

        void check(X509Certificate[] chain) throws CertificateException {
            if (chain == null || chain.length == 0 || chain[0] == null) {
                throw new CertificateException("The peer presented no certificate");
            }
            String fp;
            try {
                fp = LinkTls.fingerprint(chain[0]);
            } catch (Exception e) {
                throw new CertificateException("Unreadable peer certificate", e);
            }
            if (!policy.accepts(fp)) throw new PinMismatchException("The peer's certificate is not the pinned one");
        }

        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException { check(chain); }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException { check(chain); }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException { check(chain); }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException { check(chain); }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException { check(chain); }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException { check(chain); }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            // Self-signed peers: no CA list is advertised, so a client sends its own certificate.
            return new X509Certificate[0];
        }
    }

    // The key managers depend only on this device's identity, which is fixed for the process; the
    // trust manager differs per connection, and SSLContext.init with cached key managers is cheap.
    private static KeyManager[] cachedKeyManagers;
    private static X509Certificate cachedCert;
    private static PrivateKey cachedKey;
    private static SSLContext cachedPresented;

    private static synchronized KeyManager[] keyManagers(X509Certificate cert, PrivateKey key) throws Exception {
        if (cachedKeyManagers != null && cert == cachedCert && key == cachedKey) return cachedKeyManagers;
        java.security.KeyStore ks = java.security.KeyStore.getInstance("PKCS12");
        ks.load(null, null);
        ks.setKeyEntry("link", key, new char[0], new X509Certificate[]{cert});
        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(ks, new char[0]);
        cachedKeyManagers = kmf.getKeyManagers();
        cachedCert = cert;
        cachedKey = key;
        cachedPresented = null;
        return cachedKeyManagers;
    }

    /** A TLS context presenting this device's certificate and checking the peer's by policy. */
    public static SSLContext context(X509Certificate cert, PrivateKey key, Policy policy) throws Exception {
        KeyManager[] kms = keyManagers(cert, key);
        if (policy == PRESENTED) {
            synchronized (LinkPinning.class) {
                if (cachedPresented != null && cert == cachedCert) return cachedPresented;
            }
        }
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(kms, new TrustManager[]{new PinningTrustManager(policy)}, new java.security.SecureRandom());
        if (policy == PRESENTED) {
            synchronized (LinkPinning.class) {
                if (cert == cachedCert) cachedPresented = context;
            }
        }
        return context;
    }

    /** The peer's leaf certificate on a finished handshake. Used to attribute a connection (which
     *  paired device, which guest key for the PIN code), never to decide trust: the trust manager
     *  already did. */
    public static X509Certificate peerLeaf(SSLSession session) throws SSLPeerUnverifiedException {
        if (session == null) throw new SSLPeerUnverifiedException("no session");
        java.security.cert.Certificate[] chain = session.getPeerCertificates();
        if (chain == null || chain.length == 0 || !(chain[0] instanceof X509Certificate)) {
            throw new SSLPeerUnverifiedException("no peer certificate");
        }
        return (X509Certificate) chain[0];
    }

    /** peerLeaf() for a connected socket, or null if it is not TLS or has no peer certificate. */
    public static X509Certificate peerLeafOrNull(Socket socket) {
        if (!(socket instanceof SSLSocket)) return null;
        try {
            return peerLeaf(((SSLSocket) socket).getSession());
        } catch (Exception e) {
            return null;
        }
    }

    /** TLS 1.2 and 1.3 only. */
    public static void restrictProtocols(SSLSocket socket) {
        String[] enabled = modern(socket.getSupportedProtocols());
        if (enabled.length > 0) socket.setEnabledProtocols(enabled);
    }

    /** TLS 1.2 and 1.3 only, and a client certificate is required. */
    public static void configureServer(SSLServerSocket serverSocket) {
        String[] enabled = modern(serverSocket.getSupportedProtocols());
        if (enabled.length > 0) serverSocket.setEnabledProtocols(enabled);
        serverSocket.setNeedClientAuth(true);
    }

    private static String[] modern(String[] supported) {
        java.util.List<String> out = new java.util.ArrayList<>();
        for (String p : supported) {
            if ("TLSv1.3".equals(p) || "TLSv1.2".equals(p)) out.add(p);
        }
        return out.toArray(new String[0]);
    }
}
