package in.rodix.link;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.BeforeClass;
import org.junit.Test;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;

/**
 * The trust manager every TLS context uses (LinkPinning), with certificates generated the way the
 * app makes its own (LinkTls.generate): the pinned certificate passes, another one, an unknown one or
 * none at all fails, both in the trust manager and in a real handshake over loopback.
 */
public class LinkPinningTest {
    private static LinkTls.TlsIdentity alice;
    private static LinkTls.TlsIdentity bob;
    private static LinkTls.TlsIdentity mallory;

    @BeforeClass
    public static void makeIdentities() throws Exception {
        alice = LinkTls.generate("alice");
        bob = LinkTls.generate("bob");
        mallory = LinkTls.generate("mallory");
    }

    private static String fp(LinkTls.TlsIdentity id) {
        try {
            return LinkTls.fingerprint(id.certificate);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static LinkPinning.PinningTrustManager tm(LinkPinning.Policy policy) {
        return new LinkPinning.PinningTrustManager(policy);
    }

    // ---- the trust manager alone ----

    @Test
    public void pinnedCertificatePasses() throws Exception {
        tm(LinkPinning.exact(fp(bob))).checkServerTrusted(new X509Certificate[]{bob.certificate}, "RSA");
        tm(LinkPinning.exact(fp(bob))).checkClientTrusted(new X509Certificate[]{bob.certificate}, "RSA");
    }

    @Test
    public void pinIsCaseInsensitive() throws Exception {
        tm(LinkPinning.exact(fp(bob).toUpperCase())).checkServerTrusted(new X509Certificate[]{bob.certificate}, "RSA");
    }

    @Test(expected = LinkPinning.PinMismatchException.class)
    public void mismatchIsRefused() throws Exception {
        tm(LinkPinning.exact(fp(bob))).checkServerTrusted(new X509Certificate[]{mallory.certificate}, "RSA");
    }

    @Test(expected = LinkPinning.PinMismatchException.class)
    public void mismatchIsRefusedForClientsToo() throws Exception {
        tm(LinkPinning.exact(fp(bob))).checkClientTrusted(new X509Certificate[]{mallory.certificate}, "RSA");
    }

    @Test
    public void trustedAcceptsOnlyKnownDevices() throws Exception {
        LinkPinning.Policy known = LinkPinning.trusted(() -> Arrays.asList(fp(alice), fp(bob)));
        tm(known).checkClientTrusted(new X509Certificate[]{bob.certificate}, "RSA");
        try {
            tm(known).checkClientTrusted(new X509Certificate[]{mallory.certificate}, "RSA");
            fail("an unknown certificate must be refused");
        } catch (LinkPinning.PinMismatchException expected) {
            // refused
        }
    }

    @Test(expected = CertificateException.class)
    public void emptyTrustStoreRefusesEveryone() throws Exception {
        tm(LinkPinning.trusted(Collections::emptyList)).checkClientTrusted(new X509Certificate[]{bob.certificate}, "RSA");
    }

    @Test
    public void noCertificateIsRefusedUnderEveryPolicy() throws Exception {
        for (LinkPinning.Policy policy : Arrays.asList(LinkPinning.presented(), LinkPinning.exact(fp(bob)),
                LinkPinning.trusted(() -> Collections.singletonList(fp(bob))))) {
            for (X509Certificate[] chain : Arrays.asList(null, new X509Certificate[0], new X509Certificate[]{null})) {
                try {
                    tm(policy).checkServerTrusted(chain, "RSA");
                    fail("no certificate must be refused");
                } catch (CertificateException expected) {
                    // refused
                }
            }
        }
    }

    @Test
    public void presentedAcceptsAnyCertificate() throws Exception {
        tm(LinkPinning.presented()).checkClientTrusted(new X509Certificate[]{mallory.certificate}, "RSA");
    }

    @Test(expected = IllegalArgumentException.class)
    public void anEmptyPinIsAProgrammingError() {
        LinkPinning.exact("");
    }

    @Test
    public void mismatchIsRecognisedThroughWrappers() {
        Exception wrapped = new javax.net.ssl.SSLHandshakeException("x");
        wrapped.initCause(new LinkPinning.PinMismatchException("y"));
        assertTrue(LinkPinning.isPinMismatch(wrapped));
        assertFalse(LinkPinning.isPinMismatch(new java.io.IOException("refused")));
    }

    // ---- a real handshake over loopback ----

    /** Bob serves with serverPolicy; Alice dials with clientPolicy. True when a byte got across. */
    private static boolean handshake(LinkPinning.Policy serverPolicy, LinkPinning.Policy clientPolicy) throws Exception {
        SSLContext server = LinkPinning.context(bob.certificate, bob.privateKey, serverPolicy);
        SSLContext client = LinkPinning.context(alice.certificate, alice.privateKey, clientPolicy);
        try (SSLServerSocket listening = (SSLServerSocket) server.getServerSocketFactory().createServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            LinkPinning.configureServer(listening);
            AtomicReference<Exception> serverError = new AtomicReference<>();
            Thread accept = new Thread(() -> {
                try (SSLSocket s = (SSLSocket) listening.accept()) {
                    s.setSoTimeout(5000);
                    OutputStream out = s.getOutputStream();
                    out.write(42);
                    out.flush();
                    // Wait for the client to finish and close first. Closing here while its last handshake message
                    // is still unread makes Windows send a reset, which can beat the byte above under load.
                    s.getInputStream().read();
                } catch (Exception e) {
                    serverError.set(e);
                }
            });
            accept.start();
            try (SSLSocket s = (SSLSocket) client.getSocketFactory().createSocket(InetAddress.getLoopbackAddress(), listening.getLocalPort())) {
                s.setSoTimeout(5000);
                LinkPinning.restrictProtocols(s);
                InputStream in = s.getInputStream();
                return in.read() == 42;
            } catch (Exception e) {
                return false;
            } finally {
                accept.join(5000);
            }
        }
    }

    @Test
    public void handshakeSucceedsWithTheRightPins() throws Exception {
        assertTrue(handshake(LinkPinning.exact(fp(alice)), LinkPinning.exact(fp(bob))));
        assertTrue(handshake(LinkPinning.trusted(() -> Collections.singletonList(fp(alice))), LinkPinning.exact(fp(bob))));
        assertTrue(handshake(LinkPinning.presented(), LinkPinning.presented()));
    }

    @Test
    public void handshakeFailsWhenTheServerIsNotThePinnedOne() throws Exception {
        assertFalse(handshake(LinkPinning.presented(), LinkPinning.exact(fp(mallory))));
    }

    @Test
    public void handshakeFailsWhenTheClientIsUnknown() throws Exception {
        assertFalse(handshake(LinkPinning.trusted(() -> Collections.singletonList(fp(mallory))), LinkPinning.exact(fp(bob))));
        assertFalse(handshake(LinkPinning.exact(fp(mallory)), LinkPinning.presented()));
    }
}
