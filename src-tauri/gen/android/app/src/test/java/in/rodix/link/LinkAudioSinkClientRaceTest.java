package in.rodix.link;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import androidx.test.core.app.ApplicationProvider;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.net.URI;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;

/**
 * Regression tests for the guest that went back to the connect screen while audio kept playing: a dial still in
 * flight when the join was replaced or cancelled used to open later, join the host and play on a connection
 * nothing tracked. Robolectric supplies the Android context the client is built with.
 */
@RunWith(RobolectricTestRunner.class)
public class LinkAudioSinkClientRaceTest {

    /** A dial that never touches the network; it only records whether it was closed. */
    private static final class FakeDial extends WebSocketClient {
        boolean closed;

        FakeDial() {
            super(URI.create("wss://127.0.0.1:9"));
        }

        @Override public void close() { closed = true; }
        @Override public void onOpen(ServerHandshake handshake) { }
        @Override public void onMessage(String message) { }
        @Override public void onMessage(ByteBuffer bytes) { }
        @Override public void onClose(int code, String reason, boolean remote) { }
        @Override public void onError(Exception ex) { }
    }

    /** Records what would reach the UI. */
    private static final class Events implements LinkAudioSinkClient.Listener {
        final List<String> seen = new ArrayList<>();
        @Override public void onPinComputed(String pin) { seen.add("pin"); }
        @Override public void onAdmitted(String hostName) { seen.add("admitted"); }
        @Override public void onFormat(int sampleRate, int channels, int bitsPerSample, boolean isFloat) { seen.add("format"); }
        @Override public void onHostMuted(boolean muted) { seen.add("muted"); }
        @Override public void onEnded() { seen.add("ended"); }
        @Override public void onClosed(String reason) { seen.add("closed"); }
        @Override public void onError(String message) { seen.add("error"); }
        @Override public void onStats(long latencyMs, int bufferMs, int underruns, int dropped, boolean clockSynced) { }
    }

    private final Events events = new Events();
    private final LinkAudioSinkClient client = new LinkAudioSinkClient(ApplicationProvider.getApplicationContext(), events);

    @Test
    public void disconnectClosesDialsStillInFlight() {
        FakeDial inFlight = new FakeDial();
        client.addPendingForTest(inFlight);
        client.disconnect();
        assertTrue("a dial that has not opened yet is closed too", inFlight.closed);
        assertTrue(client.isDisconnected());
    }

    @Test
    public void aDialThatOpensAfterDisconnectClosesItselfAndJoinsNothing() {
        client.disconnect();
        FakeDial late = new FakeDial();
        assertFalse("it must not join", client.claimOnOpen(late, "10.0.0.2", 1717));
        assertTrue(late.closed);
        assertTrue("nothing reaches the UI", events.seen.isEmpty());
    }

    @Test
    public void onlyTheFirstDialToOpenWinsTheOthersAreClosed() {
        FakeDial first = new FakeDial();
        FakeDial second = new FakeDial();
        client.addPendingForTest(first);
        client.addPendingForTest(second);
        assertTrue(client.claimOnOpen(first, "10.0.0.2", 1717));
        assertTrue("the losing dial is closed as soon as one wins", second.closed);
        assertFalse(first.closed);
        FakeDial third = new FakeDial();
        assertFalse(client.claimOnOpen(third, "10.0.0.3", 1717));
        assertTrue(third.closed);
    }

    @Test
    public void messagesThatArriveAfterDisconnectAreIgnored() {
        assertTrue(client.claimOnOpen(new FakeDial(), "10.0.0.2", 1717));
        client.disconnect();
        client.handleControlMessage("{\"type\":\"admitted\",\"hostName\":\"PC\"}");
        client.handleControlMessage("{\"type\":\"ended\"}");
        assertTrue("a disconnected client never reports again", events.seen.isEmpty());
    }

    @Test
    public void theHostEndingTheSessionStopsPlaybackAndLetsGoOfTheConnection() {
        FakeDial live = new FakeDial();
        assertTrue(client.claimOnOpen(live, "10.0.0.2", 1717));
        client.handleControlMessage("{\"type\":\"ended\"}");
        assertEquals(List.of("ended"), events.seen);
        assertTrue("playback stops with the session", client.isDisconnected());
        assertTrue("the connection is closed", live.closed);
    }
}
