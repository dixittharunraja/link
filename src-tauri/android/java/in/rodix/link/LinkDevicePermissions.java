package in.rodix.link;

import in.rodix.link.util.LinkCopyOnWrite;
import in.rodix.link.security.LinkPermissionRules;

// Per-device permission store, the Java port of core/permissions.rs. Stored in
// device-permissions.json as { deviceId: { permKey: bool } }, the same layout as desktop.
// The rules are in LinkPermissionRules and the lock-free cache in LinkCopyOnWrite, both tested
// off-device; this class is the file and JSON glue.

import android.content.Context;
import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

public class LinkDevicePermissions {
    private static final String TAG = "LinkDevicePermissions";
    private static final String FILE_NAME = "device-permissions.json";

    private static File file(Context context) {
        return new File(context.getFilesDir(), FILE_NAME);
    }

    /** Where the permissions live: the app-private file, or memory in local tests. */
    interface Storage {
        /** The stored text, or null when nothing is stored yet. */
        String read(Context context) throws Exception;

        void write(Context context, String json) throws Exception;
    }

    private static final Storage FILE_STORAGE = new Storage() {
        @Override
        public String read(Context context) throws Exception {
            File f = file(context);
            return f.exists() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : null;
        }

        @Override
        public void write(Context context, String json) throws Exception {
            Files.write(file(context).toPath(), json.getBytes(StandardCharsets.UTF_8));
        }
    };

    private static volatile Storage storage = FILE_STORAGE;

    /** Local tests only: keeps the permissions in memory, starting from json (null for none). */
    static void useMemoryStorageForTests(String json) {
        final String[] held = {json};
        synchronized (WRITE_LOCK) {
            storage = new Storage() {
                @Override public String read(Context context) { return held[0]; }
                @Override public void write(Context context, String text) { held[0] = text; }
            };
            cache.reset();
            readFailed = false;
            VERSION.incrementAndGet();
        }
    }

    /** A device's stored object seen through LinkPermissionRules.Flags; null when it has none. */
    private static LinkPermissionRules.Flags flags(JSONObject devPerms) {
        if (devPerms == null) return null;
        return new LinkPermissionRules.Flags() {
            @Override public boolean has(String key) { return devPerms.has(key); }
            @Override public boolean opt(String key) { return devPerms.optBoolean(key, false); }
            @Override public boolean get(String key) throws Exception { return devPerms.getBoolean(key); }
        };
    }

    /** Whether deviceId may use permKey on this phone. Enforced here, on the exposed device; a gated
     *  key with no stored value is off (see LinkPermissionRules.allows). */
    public static boolean check(Context context, String deviceId, String permKey) {
        // Outside the try: ungated keys never depend on the file being readable.
        if (LinkPermissionRules.isUngated(permKey)) return true;
        if (deviceId == null) return false;
        try {
            JSONObject all = getAll(context);
            if (readFailed) return false;
            LinkPermissionRules.Flags device = flags(all.optJSONObject(deviceId));
            return LinkPermissionRules.allows(device, permKey);
        } catch (Exception e) {
            // Fails closed: anything unexpected while reading counts as denied.
            android.util.Log.w(TAG, "Permission check failed; denying " + permKey, e);
        }
        return false;
    }

    public static void deletePermissionsForDevice(Context context, String deviceId) {
        completeSetup(context, deviceId);
        synchronized (WRITE_LOCK) {
            try {
                JSONObject all = copyOf(getAll(context));
                if (all.has(deviceId)) {
                    all.remove(deviceId);
                    if (setAll(context, all)) {
                        android.util.Log.i(TAG, "[Link] Deleted all stored permissions for device " + deviceId.substring(0, Math.min(8, deviceId.length())));
                    }
                }
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to delete permissions for device", e);
            }
        }
    }

    // In-memory copy of the file. check() runs per peer on every gated broadcast
    // (LinkCore.broadcastToPermittedPeers), so it must not hit the disk each time.
    // Copy-on-write: packet threads read the published object without a lock, so it is never
    // mutated once published; writers build a copy under WRITE_LOCK and swap the reference.
    private static final Object WRITE_LOCK = new Object();
    // Set when the file exists but could not be parsed; see getAll.
    private static volatile boolean readFailed = false;
    private static final LinkCopyOnWrite<JSONObject> cache = new LinkCopyOnWrite<>(WRITE_LOCK);

    // Bumped by every successful write, so a cache of a decision (LinkFsAuth) can tell at once that
    // it is out of date instead of waiting for a timeout.
    private static final java.util.concurrent.atomic.AtomicLong VERSION = new java.util.concurrent.atomic.AtomicLong();

    /** Changes whenever the stored permissions change. */
    static long version() {
        return VERSION.get();
    }

    private static JSONObject copyOf(JSONObject src) throws org.json.JSONException {
        return new JSONObject(src.toString());
    }

    /** The current permissions. Shared and read-only: callers must not modify it. */
    public static JSONObject getAll(Context context) {
        return cache.get(() -> {
            try {
                String content = storage.read(context);
                return content == null ? new JSONObject() : new JSONObject(content);
            } catch (Exception e) {
                // Unreadable file: gated checks fail closed until a successful write (setAll)
                // replaces it.
                readFailed = true;
                android.util.Log.e(TAG, "Could not read permissions", e);
                return new JSONObject();
            }
        });
    }

    /** Writes and publishes the permissions; returns false (keeping the old ones) if the write failed. */
    public static boolean setAll(Context context, JSONObject permissions) {
        synchronized (WRITE_LOCK) {
            try {
                cache.publish(permissions, LinkDevicePermissions::copyOf,
                        snapshot -> storage.write(context, snapshot.toString(2)));
                readFailed = false;
                VERSION.incrementAndGet();
                return true;
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to write permissions", e);
                return false;
            }
        }
    }

    // ---- The setup step after pairing ----
    // Devices whose setup step (choosing what they may do on this phone) the user has not answered
    // yet. Kept in its own file so it survives a restart; mirrors permission-setup.json on the PC.
    private static final String SETUP_FILE = "permission-setup.json";

    private static java.util.Set<String> readSetupPending(Context context) {
        java.util.Set<String> ids = new java.util.TreeSet<>();
        if (context == null) return ids;
        try {
            File f = new File(context.getFilesDir(), SETUP_FILE);
            if (!f.exists()) return ids;
            org.json.JSONArray arr = new org.json.JSONArray(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
            for (int i = 0; i < arr.length(); i++) ids.add(arr.getString(i));
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not read the pending setup list", e);
        }
        return ids;
    }

    private static void writeSetupPending(Context context, java.util.Set<String> ids) {
        if (context == null) return;
        try {
            Files.write(new File(context.getFilesDir(), SETUP_FILE).toPath(),
                    new org.json.JSONArray(ids).toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            android.util.Log.e(TAG, "Could not save the pending setup list", e);
        }
    }

    /** Devices still waiting for the user to choose what they may do. */
    public static java.util.List<String> setupPending(Context context) {
        synchronized (WRITE_LOCK) {
            return new java.util.ArrayList<>(readSetupPending(context));
        }
    }

    public static boolean isSetupPending(Context context, String deviceId) {
        synchronized (WRITE_LOCK) {
            return readSetupPending(context).contains(deviceId);
        }
    }

    /** The user answered (or closed) the setup step for this device. */
    public static void completeSetup(Context context, String deviceId) {
        synchronized (WRITE_LOCK) {
            java.util.Set<String> ids = readSetupPending(context);
            if (ids.remove(deviceId)) writeSetupPending(context, ids);
        }
    }

    /** A newly trusted device: its starting switches (LinkPermissionRules.startingValue) replace
     *  anything stored, and its setup step becomes due. */
    public static void initializeForNewDevice(Context context, String deviceId, boolean introducedByPool) {
        synchronized (WRITE_LOCK) {
            try {
                JSONObject all = copyOf(getAll(context));
                JSONObject perms = new JSONObject();
                for (String key : LinkCapabilitiesSchema.ALL_PERMISSION_KEYS) {
                    perms.put(key, LinkPermissionRules.startingValue(key, introducedByPool));
                }
                all.put(deviceId, perms);
                setAll(context, all);
                java.util.Set<String> ids = readSetupPending(context);
                if (ids.add(deviceId)) writeSetupPending(context, ids);
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to set up permissions for a new device", e);
            }
        }
    }

    // Before the setup step existed, a switch nobody had stored meant "on". Run once on the first start
    // of this version: every device already trusted keeps the access it had, written out explicitly, so
    // the new rule (unset means off) takes nothing away from it.
    private static final String MIGRATED_FILE = "permission-model-v2";

    public static void migrateExistingDevices(Context context, java.util.Collection<String> trustedIds) {
        synchronized (WRITE_LOCK) {
            File marker = new File(context.getFilesDir(), MIGRATED_FILE);
            if (marker.exists()) return;
            try {
                JSONObject all = copyOf(getAll(context));
                if (readFailed) return; // try again next start rather than overwrite an unreadable file
                for (String id : trustedIds) {
                    JSONObject perms = all.optJSONObject(id);
                    if (perms == null) perms = new JSONObject();
                    for (String key : LinkCapabilitiesSchema.ALL_PERMISSION_KEYS) {
                        if (!perms.has(key)) perms.put(key, true);
                    }
                    all.put(id, perms);
                }
                if (setAll(context, all)) Files.write(marker.toPath(), new byte[0]);
            } catch (Exception e) {
                android.util.Log.e(TAG, "Could not carry existing permissions over", e);
            }
        }
    }

    /** Seeds a device's permissions for every key in LinkCapabilitiesSchema.ALL_PERMISSION_KEYS,
     *  keeping any values already stored. Called on each initial sync so keys added later get a
     *  value: off, unless it is a simple control. A new device is set up by initializeForNewDevice. */
    public static void initializeDeniedPermissionsForNewDevice(Context context, String deviceId) {
        synchronized (WRITE_LOCK) {
            initializeLocked(context, deviceId);
        }
    }

    private static void initializeLocked(Context context, String deviceId) {
        try {
            JSONObject all = copyOf(getAll(context));
            LinkPermissionRules.Flags existing = flags(all.optJSONObject(deviceId));
            JSONObject perms = new JSONObject();

            for (String key : LinkCapabilitiesSchema.ALL_PERMISSION_KEYS) {
                perms.put(key, LinkPermissionRules.seededValue(existing, key));
            }
            all.put(deviceId, perms);
            setAll(context, all);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to initialize permissions for device", e);
        }
    }

    /** Whether this device's clipboard may be sent to the peer. Receiving is governed by the
     *  peer's own permission for this device. Mirrors the "clipboard" check in core/host.rs. */
    public static boolean canSendClipboardTo(Context context, String deviceId) {
        return check(context, deviceId, "clipboard");
    }
}
