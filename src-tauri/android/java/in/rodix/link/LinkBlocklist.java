package in.rodix.link;

import in.rodix.link.net.LinkPoolMerge;

// Blocklist of device IDs and IPs, the Java port of the blocklist.json handling in
// core/settings.rs.

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.io.File;

public class LinkBlocklist {
    private static final String FILE_NAME = "blocklist.json";

    private static File file(Context context) {
        return new File(context.getFilesDir(), FILE_NAME);
    }

    // In-memory copy of the file: it is checked for every discovery broadcast, connection and
    // pair request. Copy-on-write: readers on packet and discovery threads use the published array
    // without a lock, so it is never changed once published; writers build a new one under
    // WRITE_LOCK and swap the reference.
    private static volatile JSONArray cache = null;
    private static final Object WRITE_LOCK = new Object();

    /** The current entries. Shared and read-only: callers must not modify it. */
    public static JSONArray getAll(Context context) {
        JSONArray current = cache;
        if (current != null) return current;
        synchronized (WRITE_LOCK) {
            if (cache != null) return cache;
            JSONArray loaded;
            try {
                File f = file(context);
                if (!f.exists()) {
                    loaded = new JSONArray();
                } else {
                    String content = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                    loaded = new JSONArray(content);
                }
            } catch (Exception e) {
                // Unreadable file: nothing is blocked until it is rewritten.
                android.util.Log.e("LinkBlocklist", "Could not read the blocklist", e);
                loaded = new JSONArray();
            }
            cache = loaded;
            return loaded;
        }
    }

    private static void setAll(Context context, JSONArray entries) {
        // Published first: a block takes effect for this run even if it cannot be saved.
        cache = entries;
        try {
            Files.write(file(context).toPath(), entries.toString(2).getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            android.util.Log.e("LinkBlocklist", "Failed to write blocklist", e);
        }
    }

    /** Mirrors is_blocked() in core/settings.rs: a plain string compare. Callers check both the
     *  device ID and the remote IP. */
    public static boolean isBlocked(Context context, String idOrIp) {
        if (idOrIp == null) return false;
        String cleanQuery = LinkPoolMerge.bareIp(idOrIp);
        JSONArray all = getAll(context);
        for (int i = 0; i < all.length(); i++) {
            JSONObject entry = all.optJSONObject(i);
            if (entry != null) {
                String entryId = entry.optString("id");
                String entryIp = entry.optString("ip", null);
                if (cleanQuery.equals(entryId) || idOrIp.equals(entryId) || cleanQuery.equals(entryIp)) return true;
            }
        }
        return false;
    }

    public static void add(Context context, String id, String label, String type) {
        add(context, id, label, type, null, null);
    }

    public static void add(Context context, String id, String label, String type, String deviceType) {
        add(context, id, label, type, deviceType, null);
    }

    public static void add(Context context, String id, String label, String type, String deviceType, String ip) {
        String cleanId = id != null ? LinkPoolMerge.bareIp(id) : null;
        String cleanIp = ip != null ? LinkPoolMerge.bareIp(ip) : null;
        if (cleanId == null) return;
        synchronized (WRITE_LOCK) {
            addLocked(context, id, label, type, deviceType, cleanId, cleanIp);
        }
    }

    private static void addLocked(Context context, String id, String label, String type, String deviceType, String cleanId, String cleanIp) {
        JSONArray all = getAll(context);
        for (int i = 0; i < all.length(); i++) {
            JSONObject entry = all.optJSONObject(i);
            if (entry != null) {
                String entryId = entry.optString("id");
                String entryIp = entry.optString("ip", null);
                if (cleanId.equals(entryId) || id.equals(entryId) || (cleanIp != null && cleanIp.equals(entryIp))) return;
            }
        }
        try {
            JSONObject entry = new JSONObject();
            entry.put("id", cleanId);
            entry.put("label", label);
            entry.put("type", type);
            entry.put("blockedAt", System.currentTimeMillis());
            if (deviceType != null) entry.put("deviceType", deviceType);
            if (cleanIp != null) entry.put("ip", cleanIp);
            JSONArray updated = new JSONArray(all.toString());
            updated.put(entry);
            setAll(context, updated);
            android.util.Log.i("LinkBlocklist", "Blocked: " + label + " (" + cleanId + ")");
        } catch (Exception e) {
            android.util.Log.e("LinkBlocklist", "Failed to add blocklist entry", e);
        }
    }

    public static void remove(Context context, String id) {
        synchronized (WRITE_LOCK) {
            JSONArray all = getAll(context);
            JSONArray filtered = new JSONArray();
            for (int i = 0; i < all.length(); i++) {
                JSONObject entry = all.optJSONObject(i);
                if (entry != null && !id.equals(entry.optString("id"))) filtered.put(entry);
            }
            setAll(context, filtered);
        }
    }
}
