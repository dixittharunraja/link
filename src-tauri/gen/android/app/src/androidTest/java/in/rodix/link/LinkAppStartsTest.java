package in.rodix.link;

import static org.junit.Assert.assertEquals;

import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;

import org.junit.Test;
import org.junit.runner.RunWith;

/** Runs on a real phone or the emulator: the app opens to its main screen without crashing. */
@RunWith(AndroidJUnit4.class)
public class LinkAppStartsTest {
    @Test
    public void theAppOpens() {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> assertEquals(Lifecycle.State.RESUMED, activity.getLifecycle().getCurrentState()));
        }
    }
}
