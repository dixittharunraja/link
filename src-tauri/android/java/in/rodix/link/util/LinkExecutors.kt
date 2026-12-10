package `in`.rodix.link.util

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The adapters' own threads: short jobs off the main thread (the core's calls block), and one timer. Bounded and
 * named, and idle threads time out, so an idle app holds almost none.
 */
object LinkExecutors {
    private fun named(prefix: String): ThreadFactory {
        val n = AtomicInteger()
        return ThreadFactory { r -> Thread(r, "$prefix-${n.incrementAndGet()}").apply { isDaemon = true } }
    }

    private val io = ThreadPoolExecutor(4, 4, 30, TimeUnit.SECONDS, LinkedBlockingQueue(), named("link-io"))
        .apply { allowCoreThreadTimeOut(true) }

    private val timer = ScheduledThreadPoolExecutor(1, named("link-timer")).apply { removeOnCancelPolicy = true }

    /** Runs a short task off the calling thread. */
    @JvmStatic
    fun run(task: Runnable) = io.execute(task)

    /** Timers not tied to the UI: session lapses. */
    @JvmStatic
    fun timer(): ScheduledExecutorService = timer
}
