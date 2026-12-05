package in.rodix.link;

// The ongoing notification for an active Audio Relay or Remote Mic session, split out of
// LinkAudioSessions because building it is pure presentation over the session statics there; the
// Mute and End buttons come back as broadcasts handled by LinkAudioSessions.onSessionAction().
final class LinkSessionNotification {
    private LinkSessionNotification() {}

    // Separate from the always-on NOTIFICATION_ID so it can be posted and cancelled independently.
    private static final int SESSION_NOTIFICATION_ID = 9992;
    private static final String SESSION_CHANNEL_ID = "link_session_channel";
    // Sessions the notification can represent, in priority order. If several are active at once,
    // only the first is shown.
    static final String KIND_AUDIOSINK_HOST = "audiosink_host";
    static final String KIND_AUDIOSINK_LISTEN = "audiosink_listen";
    static final String KIND_REMOTEMIC_HOST = "remotemic_host";

    /** Posts, rebuilds or cancels the session notification from the current session statics.
     *  Rebuilt in full each time; cancelled when no session is active. */
    static void update(android.content.Context context) {
        LinkRemoteMicServer remoteMicServer = LinkRuntime.get().remoteMicServer;
        LinkAudioSinkServer audioSinkServer = LinkRuntime.get().audioSinkServer;
        LinkAudioSinkClient audioSinkClient = LinkRuntime.get().audioSinkClient;
        if (context == null) return;
        android.app.NotificationManager notificationManager =
            (android.app.NotificationManager) context.getSystemService(android.content.Context.NOTIFICATION_SERVICE);

        String kind = null;
        String title = null;
        boolean muted = false;
        if (audioSinkServer != null) {
            kind = KIND_AUDIOSINK_HOST;
            title = "Hosting Audio Relay";
            muted = audioSinkServer.isMuted();
        } else if (audioSinkClient != null) {
            kind = KIND_AUDIOSINK_LISTEN;
            title = "Listening to Audio Relay";
            muted = audioSinkClient.isLocallyMuted();
        } else if (remoteMicServer != null) {
            kind = KIND_REMOTEMIC_HOST;
            title = "Hosting Remote Mic";
            muted = remoteMicServer.isMuted();
        }

        if (kind == null) {
            notificationManager.cancel(SESSION_NOTIFICATION_ID);
            return;
        }

        boolean isHost = !KIND_AUDIOSINK_LISTEN.equals(kind);

        android.app.NotificationChannel channel = new android.app.NotificationChannel(
            SESSION_CHANNEL_ID,
            "Active Audio Session",
            android.app.NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Shows controls for an active Audio Relay or Remote Mic session");
        notificationManager.createNotificationChannel(channel);

        android.content.Intent muteIntent = new android.content.Intent(LinkAudioSessions.ACTION_SESSION_MUTE_TOGGLE);
        muteIntent.setPackage(context.getPackageName());
        muteIntent.putExtra(LinkAudioSessions.EXTRA_SESSION_KIND, kind);
        android.app.PendingIntent mutePendingIntent = android.app.PendingIntent.getBroadcast(
            context, 1, muteIntent,
            android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE
        );

        android.content.Intent endIntent = new android.content.Intent(LinkAudioSessions.ACTION_SESSION_END);
        endIntent.setPackage(context.getPackageName());
        endIntent.putExtra(LinkAudioSessions.EXTRA_SESSION_KIND, kind);
        android.app.PendingIntent endPendingIntent = android.app.PendingIntent.getBroadcast(
            context, 2, endIntent,
            android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE
        );

        android.app.Notification.Builder builder = new android.app.Notification.Builder(context, SESSION_CHANNEL_ID);

        builder.setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(muted ? "Muted" : "Live")
            .setOngoing(true);

        String muteLabel = muted ? "Unmute" : "Mute";
        String endLabel = isHost ? "End Session" : "Disconnect";

        builder.addAction(new android.app.Notification.Action.Builder(
            android.graphics.drawable.Icon.createWithResource(context, muted ? android.R.drawable.ic_lock_silent_mode_off : android.R.drawable.ic_lock_silent_mode),
            muteLabel, mutePendingIntent
        ).build());
        builder.addAction(new android.app.Notification.Action.Builder(
            android.graphics.drawable.Icon.createWithResource(context, android.R.drawable.ic_menu_close_clear_cancel),
            endLabel, endPendingIntent
        ).build());

        notificationManager.notify(SESSION_NOTIFICATION_ID, builder.build());
    }
}
