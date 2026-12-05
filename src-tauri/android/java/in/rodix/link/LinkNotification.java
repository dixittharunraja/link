package in.rodix.link;

import in.rodix.link.security.LinkPolicy;

import android.app.Notification;
import android.service.notification.StatusBarNotification;
import org.json.JSONObject;

public class LinkNotification {
    public static final String PACKET_TYPE_NOTIFICATION = "link.notification";

    // Encoded app icons per package; chat apps post many notifications, and icons rarely change.
    private static final java.util.Map<String, String> iconCache = new java.util.concurrent.ConcurrentHashMap<>();

    // App display names per package, for the same reason.
    private static final java.util.Map<String, String> labelCache = new java.util.concurrent.ConcurrentHashMap<>();

    /** The app's display name, or its package name if it has none. */
    public static String getAppLabel(android.content.Context context, String packageName) {
        String cached = labelCache.get(packageName);
        if (cached != null) return cached;
        String label = packageName;
        try {
            android.content.pm.PackageManager pm = context.getPackageManager();
            label = pm.getApplicationLabel(pm.getApplicationInfo(packageName, 0)).toString();
        } catch (Exception ignored) {
            // Uninstalled or hidden package: fall back to the package name.
        }
        labelCache.put(packageName, label);
        return label;
    }

    /** A copy of a posted packet without the app icon, for a peer that already has it. */
    public static LinkPacket withoutIcon(LinkPacket packet) {
        try {
            JSONObject body = new JSONObject(packet.body.toString());
            body.remove("iconBase64");
            return new LinkPacket(packet.type, body);
        } catch (Exception e) {
            return packet;
        }
    }

    /** The source app's icon as a small base64 PNG so the desktop can show it, or null on
     *  failure (the desktop then uses its own icon). */
    private static String getAppIconBase64(android.content.Context context, String packageName) {
        String cached = iconCache.get(packageName);
        if (cached != null) return cached;
        try {
            android.content.pm.PackageManager pm = context.getPackageManager();
            android.graphics.drawable.Drawable drawable = pm.getApplicationIcon(packageName);
            int size = 64;
            android.graphics.Bitmap bitmap = android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888);
            android.graphics.Canvas canvas = new android.graphics.Canvas(bitmap);
            drawable.setBounds(0, 0, size, size);
            drawable.draw(canvas);

            java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, baos);
            String encoded = android.util.Base64.encodeToString(baos.toByteArray(), android.util.Base64.NO_WRAP);
            iconCache.put(packageName, encoded);
            return encoded;
        } catch (Exception e) {
            return null;
        }
    }

    public static boolean isEligible(StatusBarNotification sbn, String myPackageName) {
        Notification notification = sbn.getNotification();
        if (notification == null) return false;

        // Skip foreground-service, ongoing, local-only, call and group-summary notifications.
        // Apps that bundle notifications post a summary alongside each message, which would
        // otherwise show up twice on the desktop.
        if ((notification.flags & Notification.FLAG_FOREGROUND_SERVICE) != 0
                || (notification.flags & Notification.FLAG_ONGOING_EVENT) != 0
                || (notification.flags & Notification.FLAG_LOCAL_ONLY) != 0
                || (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0
                || Notification.CATEGORY_CALL.equals(notification.category)) {
            return false;
        }

        String packageName = sbn.getPackageName();
        if (packageName == null) return false;

        if (packageName.equals(myPackageName)) {
            return false;
        }

        // System UI's own low-battery warning is not mirrored.
        if ("com.android.systemui".equals(packageName) && "low_battery".equals(sbn.getTag())) {
            return false;
        }

        // A notification its app (or the user) marked secret is not even shown on the lock screen;
        // it does not leave the phone either.
        return LinkPolicy.notificationMirrorMode(notification.visibility, userVisibilityOverride(sbn)) != LinkPolicy.MIRROR_SKIP;
    }

    /** The lock-screen visibility the user chose for this notification's app or channel, or
     *  VISIBILITY_NO_OVERRIDE when they left it alone (or the ranking is unavailable). */
    private static int userVisibilityOverride(StatusBarNotification sbn) {
        LinkNotificationReceiver receiver = LinkNotificationReceiver.instance;
        if (receiver == null) return LinkPolicy.VISIBILITY_NO_OVERRIDE;
        try {
            android.service.notification.NotificationListenerService.RankingMap map = receiver.getCurrentRanking();
            android.service.notification.NotificationListenerService.Ranking ranking = new android.service.notification.NotificationListenerService.Ranking();
            // Public only from Android 12; on 10 and 11 the call would throw NoSuchMethodError, which
            // the catch below (Exception) would not stop, so those versions use the app's own visibility.
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S
                    && map != null && map.getRanking(sbn.getKey(), ranking)) {
                return ranking.getLockscreenVisibilityOverride();
            }
        } catch (Exception ignored) {
            // No ranking (listener rebinding): fall back to the app's own visibility.
        }
        return LinkPolicy.VISIBILITY_NO_OVERRIDE;
    }

    private static String str(CharSequence value) {
        return value != null ? value.toString() : null;
    }

    /**
     * Title, text and ticker as they may leave the phone (any can be null). Redacted per
     * LinkPolicy.notificationMirrorMode: the app's public version when it supplied one, else just
     * the app name and "Contents hidden", so the PC still shows that something arrived.
     */
    static String[] mirroredContent(StatusBarNotification sbn, String appDisplayName) {
        Notification notification = sbn.getNotification();
        android.os.Bundle extras = notification.extras;
        String title = extras != null ? str(extras.getCharSequence(Notification.EXTRA_TITLE)) : null;
        String text = extras != null ? str(extras.getCharSequence(Notification.EXTRA_TEXT)) : null;
        String bigText = extras != null ? str(extras.getCharSequence(Notification.EXTRA_BIG_TEXT)) : null;
        String ticker = str(notification.tickerText);
        if (text == null) text = bigText;

        int mode = LinkPolicy.notificationMirrorMode(notification.visibility, userVisibilityOverride(sbn), title, text, bigText, ticker);
        if (mode != LinkPolicy.MIRROR_REDACTED) return new String[]{title, text, ticker};

        Notification pub = notification.publicVersion;
        if (pub != null && pub.extras != null) {
            String pubTitle = str(pub.extras.getCharSequence(Notification.EXTRA_TITLE));
            String pubText = str(pub.extras.getCharSequence(Notification.EXTRA_TEXT));
            // A public version is meant for strangers' eyes, but it is checked for a code all the same.
            if ((pubTitle != null || pubText != null) && !LinkPolicy.looksLikeOneTimeCode(pubTitle) && !LinkPolicy.looksLikeOneTimeCode(pubText)) {
                return new String[]{pubTitle, pubText, null};
            }
        }
        return new String[]{appDisplayName != null ? appDisplayName : sbn.getPackageName(), "Contents hidden", null};
    }

    public static String getNotificationKey(StatusBarNotification sbn) {
        return sbn.getPackageName() + "|" + sbn.getId() + "|" + (sbn.getTag() != null ? sbn.getTag() : "");
    }

    public static LinkPacket createPostedPacket(android.content.Context context, StatusBarNotification sbn, String appDisplayName, String replyId) {
        try {
            Notification notification = sbn.getNotification();
            JSONObject body = new JSONObject();
            body.put("id", getNotificationKey(sbn));
            body.put("appName", appDisplayName != null ? appDisplayName : sbn.getPackageName());
            body.put("isClearable", sbn.isClearable());
            body.put("time", String.valueOf(sbn.getPostTime()));

            String iconBase64 = getAppIconBase64(context, sbn.getPackageName());
            if (iconBase64 != null) {
                body.put("iconBase64", iconBase64);
            }

            if (replyId != null) {
                body.put("requestReplyId", replyId);
            }

            String[] content = mirroredContent(sbn, appDisplayName);
            if (content[0] != null) body.put("title", content[0]);
            if (content[1] != null) body.put("text", content[1]);
            if (content[2] != null) body.put("ticker", content[2]);

            return new LinkPacket(PACKET_TYPE_NOTIFICATION, body);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    public static LinkPacket createCancelPacket(StatusBarNotification sbn) {
        try {
            JSONObject body = new JSONObject();
            body.put("id", getNotificationKey(sbn));
            body.put("isCancel", true);
            return new LinkPacket(PACKET_TYPE_NOTIFICATION, body);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    public static LinkRepliableNotification extractRepliable(Notification notification) {
        if (notification == null || notification.actions == null) return null;
        for (Notification.Action action : notification.actions) {
            if (action != null && action.getRemoteInputs() != null && action.actionIntent != null) {
                return new LinkRepliableNotification(action.actionIntent, action.getRemoteInputs());
            }
        }
        return null;
    }
}
