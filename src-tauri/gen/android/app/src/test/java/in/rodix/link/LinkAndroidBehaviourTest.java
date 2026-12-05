package in.rodix.link;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.app.Notification;
import android.content.Context;
import android.os.Process;
import android.service.notification.StatusBarNotification;

import androidx.test.core.app.ApplicationProvider;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * Behaviour that depends on real Android classes (app storage, Notification objects), which plain JVM tests can
 * only stub. Robolectric runs them on a simulated Android.
 */
@RunWith(RobolectricTestRunner.class)
public class LinkAndroidBehaviourTest {
    private final Context context = ApplicationProvider.getApplicationContext();

    @Test
    public void aSwitchTurnedOffIsSavedToTheAppsOwnStorageAndHonoured() throws Exception {
        JSONObject perms = new JSONObject().put("phone-1", new JSONObject().put("clipboard", false).put("fileaccess", true));
        assertTrue(LinkDevicePermissions.setAll(context, perms));

        File saved = new File(context.getFilesDir(), "device-permissions.json");
        assertTrue("written to the app-private file", saved.exists());
        JSONObject onDisk = new JSONObject(new String(Files.readAllBytes(saved.toPath()), StandardCharsets.UTF_8));
        assertFalse(onDisk.getJSONObject("phone-1").getBoolean("clipboard"));

        assertFalse("an explicit off wins", LinkDevicePermissions.check(context, "phone-1", "clipboard"));
        assertTrue(LinkDevicePermissions.check(context, "phone-1", "fileaccess"));
    }

    @Test
    public void aDevicePairedHereGetsTheRecommendedSetAndItsSetupStepIsDue() {
        LinkDevicePermissions.initializeForNewDevice(context, "pc-1", false);
        assertTrue(LinkDevicePermissions.check(context, "pc-1", "clipboard"));
        assertFalse(LinkDevicePermissions.check(context, "pc-1", "fileaccess"));
        assertTrue(LinkDevicePermissions.isSetupPending(context, "pc-1"));

        LinkDevicePermissions.completeSetup(context, "pc-1");
        assertFalse("answered once, not asked again", LinkDevicePermissions.isSetupPending(context, "pc-1"));
    }

    @Test
    public void aPoolDeviceGetsNothingBehindASwitchUntilTheUserChooses() {
        LinkDevicePermissions.initializeForNewDevice(context, "tv-1", true);
        assertFalse(LinkDevicePermissions.check(context, "tv-1", "clipboard"));
        assertFalse(LinkDevicePermissions.check(context, "tv-1", "location"));
        assertTrue(LinkDevicePermissions.check(context, "tv-1", "touchpad"));
        assertTrue(LinkDevicePermissions.setupPending(context).contains("tv-1"));
    }

    @Test
    public void forgettingADeviceAlsoDropsItsPendingSetup() {
        LinkDevicePermissions.initializeForNewDevice(context, "pc-2", false);
        LinkDevicePermissions.deletePermissionsForDevice(context, "pc-2");
        assertFalse(LinkDevicePermissions.isSetupPending(context, "pc-2"));
    }

    @Test
    public void devicesPairedBeforeTheUpdateKeepTheirAccessOnce() throws Exception {
        // Old rule: an unstored switch meant on. "old-1" had only clipboard turned off; "old-2" had no record at all.
        assertTrue(LinkDevicePermissions.setAll(context, new JSONObject().put("old-1", new JSONObject().put("clipboard", false))));
        LinkDevicePermissions.migrateExistingDevices(context, java.util.Arrays.asList("old-1", "old-2"));
        assertFalse(LinkDevicePermissions.check(context, "old-1", "clipboard"));
        assertTrue(LinkDevicePermissions.check(context, "old-1", "fileaccess"));
        assertTrue(LinkDevicePermissions.check(context, "old-2", "camera"));
        assertFalse("no setup step for a device the user already set up", LinkDevicePermissions.isSetupPending(context, "old-2"));

        // Runs only once: a device paired later is not swept up by it.
        LinkDevicePermissions.initializeForNewDevice(context, "new-1", true);
        LinkDevicePermissions.migrateExistingDevices(context, java.util.Arrays.asList("new-1"));
        assertFalse(LinkDevicePermissions.check(context, "new-1", "fileaccess"));
    }

    private StatusBarNotification posted(Notification notification) {
        // The constructor with a score is the one the SDK exposes to tests.
        @SuppressWarnings("deprecation")
        StatusBarNotification sbn = new StatusBarNotification("com.example.bank", "com.example.bank", 7, null, Process.myUid(), 0, 0,
                notification, Process.myUserHandle(), System.currentTimeMillis());
        return sbn;
    }

    private Notification.Builder builder() {
        return new Notification.Builder(context, "test").setSmallIcon(android.R.drawable.ic_dialog_info);
    }

    @Test
    public void anOrdinaryNotificationIsMirroredAsItIs() {
        Notification n = builder().setContentTitle("Anna").setContentText("See you at six").build();
        String[] out = LinkNotification.mirroredContent(posted(n), "Messages");
        assertEquals("Anna", out[0]);
        assertEquals("See you at six", out[1]);
    }

    @Test
    public void aOneTimeCodeIsNeverMirrored() {
        Notification n = builder().setContentTitle("Bank").setContentText("Your verification code is 482913").build();
        String[] out = LinkNotification.mirroredContent(posted(n), "Bank");
        assertArrayEquals(new String[]{"Bank", "Contents hidden", null}, out);
    }

    @Test
    public void aRedactedNotificationUsesTheAppsPublicVersionWhenItHasOne() {
        Notification pub = builder().setContentTitle("Bank").setContentText("New message").build();
        Notification n = builder().setContentTitle("Bank").setContentText("Code 113355 for your login").setPublicVersion(pub).build();
        String[] out = LinkNotification.mirroredContent(posted(n), "Bank");
        assertEquals("Bank", out[0]);
        assertEquals("New message", out[1]);
    }
}
