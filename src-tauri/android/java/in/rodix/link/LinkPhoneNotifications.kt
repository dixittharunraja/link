package `in`.rodix.link

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import uniffi.app_lib.DeviceWatch
import uniffi.app_lib.PhoneNotification
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * The phone's notifications as the Rust core mirrors them (core/mirror.rs). LinkNotificationReceiver hands over
 * each posted and removed notification; this passes it on raw (the core redacts and decides who sees it), and
 * keeps the reply action of each so a peer's typed reply can be sent back.
 */
object LinkPhoneNotifications {
    private const val TAG = "LinkPhoneNotifications"
    private const val ICON_PX = 64
    // Ranking.VISIBILITY_NO_OVERRIDE, which mirror.rs reads as "the user left it alone".
    private const val NO_OVERRIDE = -1000

    /** Set by LinkDevice while the core watches; nothing is forwarded otherwise. */
    @Volatile
    var news: DeviceWatch? = null

    /** Called when the listener (re)binds, so media sessions, which need the same access, can be watched. */
    @Volatile
    var onListenerConnected: (() -> Unit)? = null

    private class Reply(val intent: PendingIntent, val inputs: Array<RemoteInput>)

    private val replies = ConcurrentHashMap<String, Reply>()
    // Each posted notification's reply id, so an updated or removed notification's action does not pile up.
    private val replyIdByKey = ConcurrentHashMap<String, String>()
    // Chat apps post many notifications and icons rarely change.
    private val iconCache = ConcurrentHashMap<String, ByteArray>()
    private val labelCache = ConcurrentHashMap<String, String>()

    @JvmStatic
    fun listenerConnected() {
        try {
            onListenerConnected?.invoke()
        } catch (e: Exception) {
            android.util.Log.w(TAG, "Could not start watching media sessions", e)
        }
    }

    @JvmStatic
    fun posted(service: NotificationListenerService, sbn: StatusBarNotification) {
        try {
            val key = key(sbn)
            replyIdByKey.remove(key)?.let { replies.remove(it) }
            val watch = news ?: return
            if (!eligible(sbn, service.packageName)) return
            val notification = sbn.notification
            val replyId = replyAction(notification)?.let { reply ->
                UUID.randomUUID().toString().also {
                    replies[it] = reply
                    replyIdByKey[key] = it
                }
            }
            val extras = notification.extras
            val pub = notification.publicVersion?.extras
            watch.notification(
                PhoneNotification(
                    key,
                    sbn.packageName,
                    label(service, sbn.packageName),
                    sbn.isClearable,
                    sbn.postTime,
                    str(extras, Notification.EXTRA_TITLE),
                    str(extras, Notification.EXTRA_TEXT),
                    str(extras, Notification.EXTRA_BIG_TEXT),
                    notification.tickerText?.toString(),
                    str(pub, Notification.EXTRA_TITLE),
                    str(pub, Notification.EXTRA_TEXT),
                    notification.visibility,
                    userOverride(service, sbn),
                    replyId,
                    icon(service, sbn.packageName),
                ),
            )
        } catch (e: Exception) {
            android.util.Log.w(TAG, "Could not pass on a notification", e)
        }
    }

    @JvmStatic
    fun removed(service: NotificationListenerService, sbn: StatusBarNotification) {
        try {
            val key = key(sbn)
            replyIdByKey.remove(key)?.let { replies.remove(it) }
            val watch = news ?: return
            if (eligible(sbn, service.packageName)) watch.notificationRemoved(key)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "Could not pass on a removed notification", e)
        }
    }

    /** Sends [message] through the reply action stored under [replyId]; false when it is gone or refused. */
    fun reply(context: Context, replyId: String, message: String): Boolean {
        val reply = replies.remove(replyId) ?: return false
        return try {
            val intent = Intent().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val results = Bundle()
            for (input in reply.inputs) results.putCharSequence(input.resultKey, message)
            RemoteInput.addResultsToIntent(reply.inputs, intent, results)
            reply.intent.send(context, 0, intent)
            true
        } catch (e: Exception) {
            android.util.Log.e(TAG, "Could not reply to a notification", e)
            false
        }
    }

    private fun key(sbn: StatusBarNotification): String = "${sbn.packageName}|${sbn.id}|${sbn.tag ?: ""}"

    /** The filters the phone always applied: no foreground-service, ongoing, local-only, call or group-summary
     *  notifications (a bundling app posts a summary beside each message, which would show twice), none of
     *  Link's own, and not System UI's low-battery warning. Visibility (secret ones) is the core's to decide. */
    private fun eligible(sbn: StatusBarNotification, ownPackage: String): Boolean {
        val n = sbn.notification ?: return false
        val skipped = Notification.FLAG_FOREGROUND_SERVICE or Notification.FLAG_ONGOING_EVENT or
            Notification.FLAG_LOCAL_ONLY or Notification.FLAG_GROUP_SUMMARY
        if (n.flags and skipped != 0 || n.category == Notification.CATEGORY_CALL) return false
        val pkg = sbn.packageName ?: return false
        if (pkg == ownPackage) return false
        return !(pkg == "com.android.systemui" && sbn.tag == "low_battery")
    }

    private fun replyAction(notification: Notification): Reply? {
        for (action in notification.actions ?: return null) {
            val inputs = action?.remoteInputs ?: continue
            val intent = action.actionIntent ?: continue
            return Reply(intent, inputs)
        }
        return null
    }

    /** The lock-screen visibility the user chose for this app or channel, or NO_OVERRIDE. */
    private fun userOverride(service: NotificationListenerService, sbn: StatusBarNotification): Int {
        // Public only from Android 12; earlier versions would throw NoSuchMethodError.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return NO_OVERRIDE
        return try {
            val ranking = NotificationListenerService.Ranking()
            if (service.currentRanking?.getRanking(sbn.key, ranking) == true) ranking.lockscreenVisibilityOverride else NO_OVERRIDE
        } catch (e: Exception) {
            // No ranking while the listener rebinds: the app's own visibility then decides.
            NO_OVERRIDE
        }
    }

    private fun str(extras: Bundle?, key: String): String? = extras?.getCharSequence(key)?.toString()

    private fun label(context: Context, pkg: String): String = labelCache.getOrPut(pkg) {
        try {
            val pm = context.packageManager
            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
        } catch (e: Exception) {
            pkg
        }
    }

    private fun icon(context: Context, pkg: String): ByteArray? {
        iconCache[pkg]?.let { return it }
        return try {
            LinkDevice.png(context.packageManager.getApplicationIcon(pkg), ICON_PX)?.also { iconCache[pkg] = it }
        } catch (e: Exception) {
            null
        }
    }
}
