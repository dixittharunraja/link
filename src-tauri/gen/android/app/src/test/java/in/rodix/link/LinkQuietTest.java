package in.rodix.link;

import in.rodix.link.util.LinkQuiet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.Test;

// LinkQuiet replaced hundreds of inline empty catches, so it must keep exactly their semantics:
// swallow Exception, let Error through, and never let one failed close skip the next.
public class LinkQuietTest {

    @Test
    public void closeKeepsClosingAfterOneFails() {
        List<String> closed = new ArrayList<>();
        AutoCloseable failing = () -> { closed.add("a"); throw new java.io.IOException("reset"); };
        AutoCloseable fine = () -> closed.add("b");
        LinkQuiet.close(failing, null, fine);
        assertEquals(java.util.Arrays.asList("a", "b"), closed);
    }

    @Test
    public void closeAcceptsNullArrayAndNullEntries() {
        LinkQuiet.close((AutoCloseable[]) null);
        LinkQuiet.close((AutoCloseable) null);
    }

    @Test
    public void bestEffortSwallowsCheckedAndRuntimeExceptions() {
        LinkQuiet.bestEffort(() -> { throw new java.io.IOException("peer gone"); });
        LinkQuiet.bestEffort(() -> { throw new IllegalStateException("closed"); });
    }

    @Test
    public void bestEffortRunsTheAction() {
        boolean[] ran = {false};
        LinkQuiet.bestEffort(() -> ran[0] = true);
        assertTrue(ran[0]);
    }

    @Test(expected = OutOfMemoryError.class)
    public void bestEffortDoesNotHideErrors() {
        // The inline blocks caught Exception only; an Error must still surface.
        LinkQuiet.bestEffort(() -> { throw new OutOfMemoryError("test"); });
    }

    @Test(expected = AssertionError.class)
    public void closeDoesNotHideErrors() {
        LinkQuiet.close(() -> { throw new AssertionError("test"); });
    }
}
