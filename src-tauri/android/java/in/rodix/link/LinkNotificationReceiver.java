package in.rodix.link;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

public class LinkNotificationReceiver extends NotificationListenerService {
    public static volatile LinkNotificationReceiver instance = null;

    // Kept until the Java notification feature is removed; notifications now go to the Rust core
    // (LinkPhoneNotifications), so this listener is no longer called.
    public interface Listener {
        void onNotificationPosted(StatusBarNotification sbn);
        void onNotificationRemoved(StatusBarNotification sbn);
    }

    public static void setListener(Listener l) {
    }

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        instance = this;
        LinkPhoneNotifications.listenerConnected();
    }

    @Override
    public void onListenerDisconnected() {
        super.onListenerDisconnected();
        instance = null;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        LinkPhoneNotifications.posted(this, sbn);
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        LinkPhoneNotifications.removed(this, sbn);
    }

    public static boolean isPermissionGranted(android.content.Context context) {
        String enabledListeners = android.provider.Settings.Secure.getString(
                context.getContentResolver(), "enabled_notification_listeners");
        if (enabledListeners == null) return false;
        String thisComponentName = new android.content.ComponentName(context, LinkNotificationReceiver.class).flattenToString();
        return enabledListeners.contains(thisComponentName);
    }
}
