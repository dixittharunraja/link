package in.rodix.link;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import in.rodix.link.net.LinkRendezvous;

import org.junit.Test;

/** The pure rules of Connect over the internet; the shared vectors are in LinkProtocolContractTest. */
public class LinkRendezvousTest {

    @Test
    public void onlyLoopbackCountsAsATunnel() {
        assertTrue(LinkRendezvous.isTunnelAddr("127.0.0.1"));
        assertTrue(LinkRendezvous.isTunnelAddr("::ffff:127.0.0.1"));
        assertTrue(LinkRendezvous.isTunnelAddr("::1"));
        assertFalse(LinkRendezvous.isTunnelAddr("192.168.1.5"));
        assertFalse(LinkRendezvous.isTunnelAddr("100.64.0.1"));
        assertFalse(LinkRendezvous.isTunnelAddr(null));
    }

    @Test
    public void aServerMustBeAWssUrl() {
        assertTrue(LinkRendezvous.validServer(""));
        assertTrue(LinkRendezvous.validServer("wss://link.example.com"));
        assertFalse(LinkRendezvous.validServer("ws://link.example.com"));
        assertFalse(LinkRendezvous.validServer("https://link.example.com"));
        assertFalse(LinkRendezvous.validServer("wss://"));
        assertFalse(LinkRendezvous.validServer("wss://a b.com"));
        assertFalse(LinkRendezvous.validServer("wss://" + new String(new char[260]).replace('\0', 'a') + ".com"));
        assertFalse(LinkRendezvous.validServer(null));
    }
}
