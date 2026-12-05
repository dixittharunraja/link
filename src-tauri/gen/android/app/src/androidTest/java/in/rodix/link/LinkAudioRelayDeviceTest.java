package in.rodix.link;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.net.ServerSocket;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Runs on a real phone or the emulator (Android Studio: right-click this file, Run). A real audio relay server and
 * real guests talk over loopback TLS on the device, so this checks what the local tests can only simulate: a join
 * cancelled while it is still connecting never turns into a second, untracked listener (the "connect screen while
 * audio plays" bug). Uses throwaway certificates; the debug build has its own app data, so nothing of the
 * installed app is touched.
 */
@RunWith(AndroidJUnit4.class)
public class LinkAudioRelayDeviceTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private LinkAudioSinkServer server;
    private LinkAudioSinkClient kept;

    private static int freePort() throws Exception {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    private static final class Guest implements LinkAudioSinkClient.Listener {
        final CountDownLatch admitted = new CountDownLatch(1);
        @Override public void onPinComputed(String pin) { }
        @Override public void onAdmitted(String hostName) { admitted.countDown(); }
        @Override public void onFormat(int sampleRate, int channels, int bitsPerSample, boolean isFloat) { }
        @Override public void onHostMuted(boolean muted) { }
        @Override public void onEnded() { }
        @Override public void onClosed(String reason) { }
        @Override public void onError(String message) { }
        @Override public void onStats(long latencyMs, int bufferMs, int underruns, int dropped, boolean clockSynced) { }
    }

    private static final class Host implements LinkAudioSinkServer.Listener {
        @Override public void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName) { }
        @Override public void onListenerJoined(String connId, String label) { }
        @Override public void onListenerLeft(String connId) { }
        @Override public void onError(String message) { }
    }

    @After
    public void tearDown() throws Exception {
        if (kept != null) kept.disconnect();
        if (server != null) server.stop();
    }

    @Test
    public void aCancelledJoinNeverBecomesAnExtraListener() throws Exception {
        LinkTls.TlsIdentity hostId = LinkTls.generate("instrumented-host");
        LinkTls.TlsIdentity guestId = LinkTls.generate("instrumented-guest");
        int port = freePort();
        server = new LinkAudioSinkServer(context, hostId.certificate, hostId.privateKey, port, new Host());
        server.start();
        Thread.sleep(500);

        // A join that completes: one listener.
        Guest guest = new Guest();
        kept = new LinkAudioSinkClient(context, guest);
        kept.connect("127.0.0.1", port, guestId.certificate, guestId.privateKey, server.issueToken("guest-1", "Kept"), "Kept");
        assertTrue("the kept guest is admitted", guest.admitted.await(10, TimeUnit.SECONDS));

        // A second join through two addresses at once, cancelled straight away while its dials are in flight.
        LinkAudioSinkClient cancelled = new LinkAudioSinkClient(context, new Guest());
        cancelled.connect("127.0.0.1,127.0.0.1", port, guestId.certificate, guestId.privateKey, server.issueToken("guest-2", "Cancelled"), "Cancelled");
        cancelled.disconnect();

        // Give a late dial every chance to open and join.
        Thread.sleep(3000);
        assertEquals("only the kept guest listens; the cancelled join left nothing behind", 1, server.listenersSnapshot().size());
    }
}
