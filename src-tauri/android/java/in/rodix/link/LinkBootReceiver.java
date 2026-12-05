package in.rodix.link;

// Starts Link without a screen after the phone boots, or after Link is updated, so paired devices can
// reach it again without the user opening the app first. Only with "Start with the phone" on (the
// default) and at least one paired device: with nothing to connect to, there is no reason to run.
// LinkForegroundService starts LinkCore. Both broadcasts are allowed to start a foreground service from
// the background, and the service's base type (connectedDevice) may be started from boot.
public class LinkBootReceiver extends android.content.BroadcastReceiver {
    private static final String TAG = "LinkBootReceiver";

    @Override
    public void onReceive(android.content.Context context, android.content.Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (!android.content.Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !android.content.Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }
        try {
            if (!LinkSettings.startsAtBoot(context)) return;
            if (LinkTrustStore.getInstance(context).list().isEmpty()) return;
            androidx.core.content.ContextCompat.startForegroundService(
                context, new android.content.Intent(context, LinkForegroundService.class));
        } catch (Exception e) {
            // Link then starts the next time it is opened, as before.
            android.util.Log.e(TAG, "Could not start Link after " + action, e);
        }
    }
}
