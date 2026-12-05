package in.rodix.link;

import android.content.Context;
import android.util.Log;

import android.content.Intent;

import java.util.ArrayList;
import java.util.List;

// Direct Share: each paired device published as a share-sheet shortcut (res/xml/shortcuts.xml), with
// its own name and an icon for its type, and the types remembered so a device that is not connected
// keeps its icon. Split out of LinkShare, which keeps the transfers.
final class LinkShareShortcuts {
    private static final String TAG = "LinkShare";
    private static final String SHORTCUT_PREFIX = "link-share-";
    static final String SHORTCUT_CATEGORY = "in.rodix.link.category.SHARE_TARGET";

    private LinkShareShortcuts() {}

    /** Tells the system a device was just shared to, which ranks its share-sheet shortcut higher next time. */
    static void reportUsed(Context context, String deviceId) {
        try {
            androidx.core.content.pm.ShortcutManagerCompat.reportShortcutUsed(context.getApplicationContext(), SHORTCUT_PREFIX + deviceId);
        } catch (Exception ignored) {
            // Usage ranking for the share sheet only; a failure changes nothing visible.
        }
    }

    static String deviceIdFromShortcut(String shortcutId) {
        return shortcutId != null && shortcutId.startsWith(SHORTCUT_PREFIX) ? shortcutId.substring(SHORTCUT_PREFIX.length()) : null;
    }

    private static String publishedSignature = null;

    /** Publishes the share-sheet shortcuts again only when the paired devices (or their names) changed since last time. */
    public static void refreshShortcutsIfChanged(Context context, LinkDeviceManager dm) {
        StringBuilder signature = new StringBuilder();
        java.util.Map<String, String> liveTypes = knownTypes(context, dm);
        for (LinkTrustStore.TrustedDevice d : dm.getTrustStore().list()) {
            signature.append(d.deviceId).append('=').append(d.deviceName).append('=').append(typeFor(context, liveTypes, d.deviceId)).append(';');
        }
        String now = signature.toString();
        if (now.equals(publishedSignature)) return;
        publishedSignature = now;
        refreshShortcuts(context, dm);
    }

    /**
     * Publishes one share-sheet target per paired device (see res/xml/shortcuts.xml). Each shortcut is long-lived and
     * carries a Person, which is what makes the system share sheet offer it as its own "Direct Share" tile instead of
     * only the app's single row.
     */
    public static void refreshShortcuts(Context context, LinkDeviceManager dm) {
        try {
            Context app = context.getApplicationContext();
            List<androidx.core.content.pm.ShortcutInfoCompat> list = new ArrayList<>();
            int max = androidx.core.content.pm.ShortcutManagerCompat.getMaxShortcutCountPerActivity(app);
            if (max <= 0) max = 4;
            int rank = 0;
            java.util.Map<String, String> liveTypes = knownTypes(app, dm);
            for (LinkTrustStore.TrustedDevice d : dm.getTrustStore().list()) {
                if (list.size() >= max) break;
                androidx.core.graphics.drawable.IconCompat icon = deviceIcon(typeFor(app, liveTypes, d.deviceId));
                String label = (d.deviceName != null && !d.deviceName.isEmpty() ? d.deviceName : "Device") + " (Link)";
                Intent intent = new Intent(app, ShareActivity.class).setAction(Intent.ACTION_SEND);
                androidx.core.app.Person person = new androidx.core.app.Person.Builder()
                        .setName(label)
                        .setKey(SHORTCUT_PREFIX + d.deviceId)
                        .setIcon(icon)
                        .build();
                list.add(new androidx.core.content.pm.ShortcutInfoCompat.Builder(app, SHORTCUT_PREFIX + d.deviceId)
                        .setShortLabel(label)
                        .setLongLabel(label)
                        .setLongLived(true)
                        .setIsConversation()
                        .setPerson(person)
                        .setRank(rank++)
                        .setIcon(icon)
                        .setCategories(java.util.Collections.singleton(SHORTCUT_CATEGORY))
                        .setIntent(intent)
                        .build());
            }
            boolean ok = androidx.core.content.pm.ShortcutManagerCompat.setDynamicShortcuts(app, list);
            Log.i(TAG, "Published " + list.size() + " share shortcuts, accepted=" + ok);
        } catch (Exception e) {
            Log.w(TAG, "Could not publish share shortcuts", e);
        }
    }

    // ---- Device icons: each tile shows what kind of device it is (phone, laptop, tablet, TV); the system adds Link's own
    // badge in the corner. The type comes from the device when it connects, and is remembered for when it is offline.

    private static final String TYPES_PREFS = "link_share_device_types";

    private static java.util.Map<String, String> knownTypes(Context context, LinkDeviceManager dm) {
        android.content.SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(TYPES_PREFS, Context.MODE_PRIVATE);
        android.content.SharedPreferences.Editor edit = null;
        java.util.Map<String, String> live = new java.util.HashMap<>();
        for (LinkDeviceManager.ConnectedPeerInfo info : dm.connectedPeers()) {
            if (!info.trusted || info.identity == null || info.identity.deviceType == null || info.identity.deviceType.isEmpty()) continue;
            live.put(info.identity.deviceId, info.identity.deviceType);
            if (!info.identity.deviceType.equals(prefs.getString(info.identity.deviceId, null))) {
                if (edit == null) edit = prefs.edit();
                edit.putString(info.identity.deviceId, info.identity.deviceType);
            }
        }
        if (edit != null) edit.apply();
        return live;
    }

    /** The type a paired device last reported ("desktop", "phone", "tv"...): from its live connection
     *  when it is connected, else the one remembered (from its last connection or a pool list), else null. */
    static String knownDeviceType(Context context, LinkDeviceManager dm, String deviceId) {
        String live = dm != null ? dm.deviceTypeOf(deviceId) : null;
        if (live != null && !live.isEmpty()) return live;
        return context.getApplicationContext().getSharedPreferences(TYPES_PREFS, Context.MODE_PRIVATE).getString(deviceId, null);
    }

    /** A short plain word ("phone", "tv", "desktop"); anything else from the wire is ignored. Mirrors
     *  TrustStore::valid_device_type in trust.rs. */
    static boolean validDeviceType(String type) {
        return type != null && !type.isEmpty() && type.length() <= 16 && type.matches("[A-Za-z0-9]+");
    }

    /** Remembers the type a paired device reported itself when it connected; its own word replaces any other.
     *  Returns whether that changed what was remembered. */
    static boolean rememberDeviceType(Context context, String deviceId, String type) {
        if (!validDeviceType(type)) return false;
        android.content.SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(TYPES_PREFS, Context.MODE_PRIVATE);
        if (type.equals(prefs.getString(deviceId, null))) return false;
        prefs.edit().putString(deviceId, type).apply();
        return true;
    }

    /** Remembers a type a pool list gave for a device, unless one is already known (the device's own word wins). */
    static void learnDeviceType(Context context, String deviceId, String type) {
        if (!validDeviceType(type)) return;
        android.content.SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(TYPES_PREFS, Context.MODE_PRIVATE);
        if (prefs.getString(deviceId, null) == null) prefs.edit().putString(deviceId, type).apply();
    }

    private static String typeFor(Context context, java.util.Map<String, String> live, String deviceId) {
        String type = live.get(deviceId);
        if (type != null) return type;
        return context.getApplicationContext().getSharedPreferences(TYPES_PREFS, Context.MODE_PRIVATE).getString(deviceId, "phone");
    }

    // The same simple outline shapes as the app's own device icon (DeviceIcon.tsx), drawn on a round dark tile.
    private static androidx.core.graphics.drawable.IconCompat deviceIcon(String type) {
        final int size = 192;
        android.graphics.Bitmap bitmap = android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888);
        android.graphics.Canvas canvas = new android.graphics.Canvas(bitmap);
        android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        paint.setColor(0xFF0F172A);
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint);

        paint.setStyle(android.graphics.Paint.Style.STROKE);
        paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
        paint.setStrokeJoin(android.graphics.Paint.Join.ROUND);
        paint.setStrokeWidth(8f);
        paint.setColor(0xFF60A5FA);
        // The shapes are laid out on a 24 x 24 grid; this maps the grid onto the middle of the tile.
        final float scale = 88f / 24f;
        final float offset = (size - 88f) / 2f;
        String t = type == null ? "phone" : type.toLowerCase(java.util.Locale.ROOT);
        if ("tablet".equals(t)) {
            canvas.drawRoundRect(box(4, 2, 20, 22, scale, offset), 3 * scale, 3 * scale, paint);
            canvas.drawPoint(offset + 12 * scale, offset + 18 * scale, paint);
        } else if ("laptop".equals(t) || "desktop".equals(t) || "pc".equals(t) || "computer".equals(t)) {
            canvas.drawRoundRect(box(2, 3, 22, 17, scale, offset), 2 * scale, 2 * scale, paint);
            canvas.drawLine(offset + 8 * scale, offset + 21 * scale, offset + 16 * scale, offset + 21 * scale, paint);
            canvas.drawLine(offset + 12 * scale, offset + 17 * scale, offset + 12 * scale, offset + 21 * scale, paint);
        } else if ("tv".equals(t)) {
            canvas.drawRoundRect(box(2, 3, 22, 17, scale, offset), 2 * scale, 2 * scale, paint);
            canvas.drawLine(offset + 10 * scale, offset + 21 * scale, offset + 14 * scale, offset + 21 * scale, paint);
        } else {
            canvas.drawRoundRect(box(5, 2, 19, 22, scale, offset), 2.5f * scale, 2.5f * scale, paint);
            canvas.drawPoint(offset + 12 * scale, offset + 18 * scale, paint);
        }
        return androidx.core.graphics.drawable.IconCompat.createWithBitmap(bitmap);
    }

    private static android.graphics.RectF box(float left, float top, float right, float bottom, float scale, float offset) {
        return new android.graphics.RectF(offset + left * scale, offset + top * scale, offset + right * scale, offset + bottom * scale);
    }
}
