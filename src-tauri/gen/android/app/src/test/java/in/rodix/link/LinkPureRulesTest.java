package in.rodix.link;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;


/** The pure rules behind sessions. */
public class LinkPureRulesTest {
    // ---- sessions ----

    @Test
    public void sessionsMakeAPeerActiveUntilTheyEnd() {
        LinkSessions.Table t = new LinkSessions.Table();
        assertFalse(t.isActive("a", 0));
        t.begin("a", LinkSessions.Kind.TRANSFER);
        t.begin("a", LinkSessions.Kind.TRANSFER);
        assertTrue(t.isActive("a", 0));
        assertFalse(t.isActive("b", 0));
        assertFalse(t.anyRealtime(0));
        t.end("a", LinkSessions.Kind.TRANSFER);
        assertTrue(t.isActive("a", 0));
        t.end("a", LinkSessions.Kind.TRANSFER);
        assertFalse(t.isActive("a", 0));
    }

    @Test
    public void touchedSessionsLapse() {
        LinkSessions.Table t = new LinkSessions.Table();
        t.touch("a", LinkSessions.Kind.INPUT, 0);
        assertTrue(t.isActive("a", LinkSessions.TOUCH_MS - 1));
        assertTrue(t.anyRealtime(LinkSessions.TOUCH_MS - 1));
        assertFalse(t.isActive("a", LinkSessions.TOUCH_MS));
        assertFalse(t.anyRealtime(LinkSessions.TOUCH_MS));
    }

    @Test
    public void onlyStreamsAndInputAreRealtime() {
        LinkSessions.Table t = new LinkSessions.Table();
        t.begin("a", LinkSessions.Kind.SPEED_TEST);
        assertFalse(t.anyRealtime(0));
        t.begin("a", LinkSessions.Kind.REMOTE_CONTROL);
        assertTrue(t.anyRealtime(0));
    }

}
