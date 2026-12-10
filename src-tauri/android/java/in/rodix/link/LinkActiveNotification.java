package in.rodix.link;

// The persistent "Link is active" notification. Its own class because two owners post it: LinkProcess when it
// starts and LinkForegroundService via startForeground(), with the same ID so both are one notification.

final class LinkActiveNotification {
    private static final String CHANNEL_ID = "link_foreground_channel";
    /** Shared with LinkForegroundService's startForeground, so both post the same notification. */
    static final int ID = 9991;

    private LinkActiveNotification() {}

    static android.app.Notification build(android.content.Context context) {
        android.app.NotificationManager notificationManager = (android.app.NotificationManager) context.getSystemService(android.content.Context.NOTIFICATION_SERVICE);

        android.app.NotificationChannel channel = new android.app.NotificationChannel(
            CHANNEL_ID,
            "Link Active Status",
            android.app.NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Shows persistent status for Link connectivity");
        notificationManager.createNotificationChannel(channel);

        // Launches the invisible LinkSendClipboard activity instead of a broadcast: Android 10+
        // denies clipboard reads to apps without focus, and a broadcast receiver never has it.
        // A no-UI activity briefly gains focus, which allows the read.
        android.content.Intent sendIntent = new android.content.Intent(context, LinkSendClipboard.class);
        sendIntent.setFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK | android.content.Intent.FLAG_ACTIVITY_NO_ANIMATION);
        android.app.PendingIntent sendPendingIntent = android.app.PendingIntent.getActivity(
            context,
            0,
            sendIntent,
            android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE
        );

        android.app.Notification.Builder builder = new android.app.Notification.Builder(context, CHANNEL_ID);

        builder.setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Link is active")
            .setContentText("Tap Send Clipboard to copy to connected devices")
            .setOngoing(true);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            // Shown at once rather than after the up-to-10 s delay Android 12+ gives service
            // notifications, so the user sees what keeps Link running.
            builder.setForegroundServiceBehavior(android.app.Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }

        android.app.Notification.Action action = new android.app.Notification.Action.Builder(
            android.graphics.drawable.Icon.createWithResource(context, android.R.drawable.ic_menu_send),
            "Send Clipboard",
            sendPendingIntent
        ).build();
        builder.addAction(action);

        return builder.build();
    }

    static void show(android.content.Context context) {
        android.app.NotificationManager notificationManager = (android.app.NotificationManager) context.getSystemService(android.content.Context.NOTIFICATION_SERVICE);
        notificationManager.notify(ID, build(context));
    }
}
