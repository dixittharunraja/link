package `in`.rodix.link

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/**
 * Asks the user to let Link capture (the system's "start recording or casting" dialog) for a caller that is
 * not an activity: the core's audio adapter, from a worker thread. Invisible; it finishes with the answer.
 */
class ProjectionConsentActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // From the intent, so a recreated activity still answers its own ask().
        request = intent.getLongExtra(EXTRA_REQUEST, -1)
        if (savedInstanceState != null) return
        val manager = getSystemService(MediaProjectionManager::class.java)
        if (manager == null) {
            deliver(null)
            return
        }
        // The whole screen only: a viewer's taps land anywhere on it, so sharing a single app would show less than it
        // lets them steer.
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            manager.createScreenCaptureIntent()
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, REQUEST)
    }

    @Deprecated("The platform result API; this activity has no AndroidX host.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        deliver(if (resultCode == RESULT_OK && data != null) Consent(resultCode, data) else null)
    }

    override fun onDestroy() {
        // Dismissed some other way (the activity was destroyed): the request is answered as refused.
        if (isFinishing) pending.remove(request)?.complete(null)
        super.onDestroy()
    }

    private fun deliver(consent: Consent?) {
        pending.remove(request)?.complete(consent)
        finish()
    }

    /** What getMediaProjection needs. */
    class Consent(val resultCode: Int, val data: Intent)

    /** Which ask() this activity answers, so a late answer to one that timed out never answers the next. */
    private var request = -1L

    companion object {
        private const val REQUEST = 1
        private const val EXTRA_REQUEST = "in.rodix.link.consent.request"
        private val pending = java.util.concurrent.ConcurrentHashMap<Long, CompletableFuture<Consent?>>()
        private val requests = java.util.concurrent.atomic.AtomicLong()

        /** Asks and waits (off the main thread) up to [timeoutSeconds]; null when refused or unanswered. */
        @Synchronized
        fun ask(context: Context, timeoutSeconds: Long): Consent? {
            val id = requests.incrementAndGet()
            val answer = CompletableFuture<Consent?>()
            pending[id] = answer
            context.startActivity(
                Intent(context, ProjectionConsentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(EXTRA_REQUEST, id),
            )
            return try {
                answer.get(timeoutSeconds, TimeUnit.SECONDS)
            } catch (e: Exception) {
                null
            } finally {
                pending.remove(id)
            }
        }
    }
}
