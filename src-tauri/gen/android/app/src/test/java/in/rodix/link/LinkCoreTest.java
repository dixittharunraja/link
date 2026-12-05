package in.rodix.link;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * The core runs for the whole process and screens come and go (LinkPlugin attaches on load and detaches
 * when its activity is destroyed). Android may create the new activity before it destroys the old one,
 * so the old screen's late detach must not cut off the new screen.
 */
public class LinkCoreTest {
    @Test
    public void aLateDetachOfAnOldScreenKeepsTheNewOne() {
        LinkCore core = new LinkCore(new android.app.Activity());
        LinkPlugin oldScreen = new LinkPlugin(new android.app.Activity());
        LinkPlugin newScreen = new LinkPlugin(new android.app.Activity());

        core.attach(oldScreen);
        core.attach(newScreen);
        core.detach(oldScreen);
        assertTrue(core.hasPage());

        core.detach(newScreen);
        assertFalse(core.hasPage());
    }

    @Test
    public void withNoScreenOpenEventsGoNowhereAndThereIsNoActivity() {
        LinkCore core = new LinkCore(new android.app.Activity());
        assertFalse(core.hasPage());
        assertNull(core.activity());
        // Running in the background after a reboot: an event has no page to reach and must not throw.
        core.trigger("deviceConnected", new app.tauri.plugin.JSObject());
    }
}
