package in.rodix.link;

import in.rodix.link.util.LinkCopyOnWrite;
import in.rodix.link.security.LinkPermissionRules;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;

import org.junit.Test;

// Local JVM tests for what LinkDevicePermissions rests on: the copy-on-write cache
// (LinkCopyOnWrite) that packet threads read without a lock, and the check/seed rules
// (LinkPermissionRules) mirrored from core/permissions.rs. The store's JSON glue needs org.json,
// which is only a stub off-device, so it is not exercised here.
public class LinkDevicePermissionsTest {

    // ---- Copy-on-write cache ----

    private static Map<String, Boolean> copy(Map<String, Boolean> m) {
        return new HashMap<>(m);
    }

    @Test
    public void theLoaderRunsOnceAndReadersShareThePublishedObject() {
        LinkCopyOnWrite<Map<String, Boolean>> cache = new LinkCopyOnWrite<>(new Object());
        int[] loads = {0};
        Map<String, Boolean> first = cache.get(() -> { loads[0]++; return new HashMap<>(); });
        Map<String, Boolean> second = cache.get(() -> { loads[0]++; return new HashMap<>(); });
        assertSame(first, second);
        assertEquals(1, loads[0]);
    }

    @Test
    public void aWriterKeepingItsObjectCannotChangeThePublishedOne() {
        LinkCopyOnWrite<Map<String, Boolean>> cache = new LinkCopyOnWrite<>(new Object());
        Map<String, Boolean> mine = new HashMap<>();
        mine.put("clipboard", true);
        try {
            cache.publish(mine, LinkDevicePermissionsTest::copy, snapshot -> {});
        } catch (Exception e) {
            throw new AssertionError(e);
        }
        mine.put("clipboard", false);
        mine.put("camera", true);
        Map<String, Boolean> published = cache.get(HashMap::new);
        assertNotSame(mine, published);
        assertEquals(Boolean.TRUE, published.get("clipboard"));
        assertFalse(published.containsKey("camera"));
    }

    @Test
    public void aSnapshotAReaderHoldsIsUntouchedByALaterWrite() throws Exception {
        LinkCopyOnWrite<Map<String, Boolean>> cache = new LinkCopyOnWrite<>(new Object());
        Map<String, Boolean> initial = new HashMap<>();
        initial.put("fileaccess", true);
        cache.publish(initial, LinkDevicePermissionsTest::copy, snapshot -> {});
        Map<String, Boolean> held = cache.get(HashMap::new);

        Map<String, Boolean> next = copy(held);
        next.put("fileaccess", false);
        cache.publish(next, LinkDevicePermissionsTest::copy, snapshot -> {});

        assertEquals(Boolean.TRUE, held.get("fileaccess"));
        assertEquals(Boolean.FALSE, cache.get(HashMap::new).get("fileaccess"));
    }

    @Test
    public void theWriterPersistsTheSnapshotThatIsThenPublished() throws Exception {
        LinkCopyOnWrite<Map<String, Boolean>> cache = new LinkCopyOnWrite<>(new Object());
        Object[] written = {null};
        cache.publish(new HashMap<>(), LinkDevicePermissionsTest::copy, snapshot -> written[0] = snapshot);
        assertSame(written[0], cache.get(HashMap::new));
    }

    @Test
    public void aFailedWriteKeepsTheOldValuePublished() throws Exception {
        LinkCopyOnWrite<Map<String, Boolean>> cache = new LinkCopyOnWrite<>(new Object());
        Map<String, Boolean> old = new HashMap<>();
        old.put("location", true);
        cache.publish(old, LinkDevicePermissionsTest::copy, snapshot -> {});
        Map<String, Boolean> before = cache.get(HashMap::new);

        Map<String, Boolean> denied = new HashMap<>();
        denied.put("location", false);
        try {
            cache.publish(denied, LinkDevicePermissionsTest::copy, snapshot -> { throw new IOException("disk full"); });
            fail("the write error must reach the caller");
        } catch (IOException expected) {
            // setAll() turns this into false.
        }
        assertSame(before, cache.get(HashMap::new));
        assertEquals(Boolean.TRUE, cache.get(HashMap::new).get("location"));
    }

    @Test
    public void aPublishBeforeAnyReadMeansTheFileIsNeverLoaded() throws Exception {
        LinkCopyOnWrite<Map<String, Boolean>> cache = new LinkCopyOnWrite<>(new Object());
        cache.publish(new HashMap<>(), LinkDevicePermissionsTest::copy, snapshot -> {});
        cache.get(() -> { throw new AssertionError("loader must not run"); });
    }

    // ---- Rules ----

    private static LinkPermissionRules.Flags flags(Map<String, Object> stored) {
        return new LinkPermissionRules.Flags() {
            @Override public boolean has(String key) { return stored.containsKey(key); }
            @Override public boolean opt(String key) { return Boolean.TRUE.equals(stored.get(key)); }
            @Override public boolean get(String key) throws Exception {
                Object v = stored.get(key);
                if (!(v instanceof Boolean)) throw new Exception("not a boolean: " + key);
                return (Boolean) v;
            }
        };
    }

    @Test
    public void ungatedKeysMatchTheDesktopList() {
        // UNGATED_KEYS in core/permissions.rs.
        for (String key : Arrays.asList("lock", "systemvolume", "mpris", "presenter", "touchpad", "flashlight", "dnd")) {
            assertTrue(key, LinkPermissionRules.isUngated(key));
        }
        for (String key : Arrays.asList("fileaccess", "clipboard", "remoteinput", "remotecontrol", "camera", "location", "notification", "telephony", "runcommand")) {
            assertFalse(key, LinkPermissionRules.isUngated(key));
        }
    }

    @Test
    public void ungatedKeysPassEvenWhenStoredOffOrForAnUnknownDevice() {
        Map<String, Object> stored = new HashMap<>();
        stored.put("lock", false);
        assertTrue(LinkPermissionRules.allows(flags(stored), "lock"));
        assertTrue(LinkPermissionRules.allows(null, "dnd"));
    }

    @Test
    public void aGatedKeyWithNothingStoredIsOff() {
        for (String key : LinkCapabilitiesSchema.ALL_PERMISSION_KEYS) {
            if (LinkPermissionRules.isUngated(key)) continue;
            assertFalse(key, LinkPermissionRules.allows(null, key));
            assertFalse(key, LinkPermissionRules.allows(flags(new HashMap<>()), key));
        }
    }

    @Test
    public void anExplicitFalseIsHonouredAndANonBooleanCountsAsOff() {
        Map<String, Object> stored = new HashMap<>();
        stored.put("clipboard", true);
        stored.put("camera", false);
        stored.put("location", "yes");
        assertTrue(LinkPermissionRules.allows(flags(stored), "clipboard"));
        assertFalse(LinkPermissionRules.allows(flags(stored), "camera"));
        assertFalse(LinkPermissionRules.allows(flags(stored), "location"));
        assertFalse(LinkPermissionRules.allows(flags(stored), "fileaccess"));
    }

    @Test
    public void seedingKeepsStoredValuesAndKeysAddedLaterStartOff() throws Exception {
        Map<String, Object> stored = new HashMap<>();
        stored.put("fileaccess", true);
        stored.put("clipboard", false);
        assertTrue(LinkPermissionRules.seededValue(flags(stored), "fileaccess"));
        assertFalse(LinkPermissionRules.seededValue(flags(stored), "clipboard"));
        assertFalse(LinkPermissionRules.seededValue(flags(stored), "camera"));
        assertTrue(LinkPermissionRules.seededValue(flags(stored), "touchpad"));
    }

    @Test
    public void aDevicePairedHereStartsWithTheRecommendedSet() {
        // Must match RECOMMENDED_KEYS in permissions.rs and the UI presets.
        for (String key : Arrays.asList("telephony", "notification", "notificationMirroring", "clipboard", "location", "joystick", "lock", "touchpad")) {
            assertTrue(key, LinkPermissionRules.startingValue(key, false));
        }
        for (String key : Arrays.asList("fileaccess", "remoteinput", "remotecontrol", "runcommand", "camera")) {
            assertFalse(key, LinkPermissionRules.startingValue(key, false));
        }
    }

    @Test
    public void aDeviceIntroducedByThePoolGetsNothingBehindASwitch() {
        for (String key : LinkCapabilitiesSchema.ALL_PERMISSION_KEYS) {
            assertEquals(key, LinkPermissionRules.isUngated(key), LinkPermissionRules.startingValue(key, true));
        }
    }

    @Test(expected = Exception.class)
    public void aCorruptStoredValueAbortsSeedingInsteadOfBeingOverwritten() throws Exception {
        Map<String, Object> stored = new HashMap<>();
        stored.put("camera", "maybe");
        LinkPermissionRules.seededValue(flags(stored), "camera");
    }

    @Test
    public void theSeededKeysHaveNoDuplicates() {
        String[] keys = LinkCapabilitiesSchema.ALL_PERMISSION_KEYS;
        assertEquals(keys.length, new HashSet<>(Arrays.asList(keys)).size());
    }
}
