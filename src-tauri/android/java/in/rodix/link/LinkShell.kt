package `in`.rodix.link

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import uniffi.app_lib.Shell
import java.io.File
import java.util.Locale

/**
 * The phone's shell for the Rust core (core/platform, `Shell`): other apps open files and links, notifications
 * show with no screen open, and a partial wake lock keeps the CPU up while the file server works.
 */
class LinkShell(context: Context) : Shell {
    private val app = context.applicationContext
    private val wakeLock: PowerManager.WakeLock? =
        app.getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Link:fs-cpu")?.apply { setReferenceCounted(false) }

    override fun openWith(target: String, mime: String?): Boolean {
        return try {
            app.startActivity(viewIntent(target, mime) ?: return false)
            true
        } catch (e: Exception) {
            android.util.Log.w(TAG, "No app could open it", e)
            false
        }
    }

    override fun notify(title: String, body: String, openPath: String?) {
        try {
            val nm = app.getSystemService(NotificationManager::class.java) ?: return
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(NotificationChannel(CHANNEL, "File sharing", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Files sent to and received from your other devices"
                })
            }
            val tap = openPath?.let { viewIntent(it, null) } ?: app.packageManager.getLaunchIntentForPackage(app.packageName) ?: Intent()
            tap.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val pending = PendingIntent.getActivity(app, (openPath ?: title).hashCode(), tap, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val notification = Notification.Builder(app, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            nm.notify(7000 + ((title + body).hashCode() and 0x7ff), notification)
        } catch (e: Exception) {
            android.util.Log.w(TAG, "Could not post a notification", e)
        }
    }

    override fun holdAwake(held: Boolean) {
        val lock = wakeLock ?: return
        // Each request asks again; the lock lapses 45 s after the last, so an idle server never keeps the phone up.
        if (held) lock.acquire(45_000L) else if (lock.isHeld) lock.release()
    }

    /** ACTION_VIEW for a link, or for a file through the app's FileProvider (another app gets read access). */
    private fun viewIntent(target: String, mime: String?): Intent? {
        val intent = Intent(Intent.ACTION_VIEW).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (target.startsWith("https://") || target.startsWith("http://")) {
            // A file stream (core/fs_stream.rs) names its file: with its type a player opens it, not the browser.
            val ext = MimeTypeMap.getFileExtensionFromUrl(target).lowercase(Locale.ROOT)
            val type = mime ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            return if (type == null) intent.setData(Uri.parse(target)) else intent.setDataAndType(Uri.parse(target), type)
        }
        val file = File(target)
        if (!file.isFile) return null
        val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", file)
        val type = mime ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase(Locale.ROOT)) ?: "*/*"
        return intent.setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    companion object {
        private const val TAG = "LinkShell"
        private const val CHANNEL = "link_share"
    }
}
