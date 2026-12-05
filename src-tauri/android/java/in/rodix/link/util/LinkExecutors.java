package in.rodix.link.util;

import android.util.Log;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionHandler;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

// The app's threads, in one place. Every pool is bounded and named, and idle threads time out, so a
// burst (a reconnect storm, a subnet sweep) cannot grow the thread count without limit and an idle
// app holds almost no threads. Code that used to say `new Thread(...).start()` now picks one of these.
public final class LinkExecutors {
    private static final String TAG = "LinkExecutors";

    private LinkExecutors() {}

    private static ThreadFactory named(String prefix) {
        AtomicInteger n = new AtomicInteger();
        return r -> {
            Thread t = new Thread(r, prefix + "-" + n.incrementAndGet());
            t.setDaemon(true);
            return t;
        };
    }

    private static RejectedExecutionHandler logAndDrop(String pool) {
        return (r, executor) -> Log.w(TAG, "The " + pool + " pool is full; dropped a task");
    }

    // Short blocking jobs: dialling a peer, reading a shared file, a lookup that must stay off the
    // main thread. 16 threads, 512 queued; anything beyond that is dropped and logged.
    private static final ThreadPoolExecutor IO = new ThreadPoolExecutor(16, 16, 30, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(512), named("link-io"), logAndDrop("io"));

    // Jobs that run for as long as something is open: a socket's reader, a server's accept loop, an
    // audio pump. They each hold a thread, so there is no queue; the cap only stops a runaway.
    private static final ThreadPoolExecutor LOOPS = new ThreadPoolExecutor(0, 128, 30, TimeUnit.SECONDS,
            new SynchronousQueue<>(), named("link-loop"), new ThreadPoolExecutor.AbortPolicy());

    // The subnet sweep's probes: many short connects that mostly time out, kept apart so they cannot
    // starve the io pool. 16 threads at most; a sweep queues its 253 probes behind them.
    private static final ThreadPoolExecutor SWEEP = new ThreadPoolExecutor(16, 16, 10, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(1024), named("link-sweep"), logAndDrop("sweep"));

    // Timers that are not tied to the UI: the connection heartbeat, idle stops, expiries.
    private static final ScheduledThreadPoolExecutor TIMER = new ScheduledThreadPoolExecutor(1, named("link-timer"));

    static {
        IO.allowCoreThreadTimeOut(true);
        SWEEP.allowCoreThreadTimeOut(true);
        TIMER.setRemoveOnCancelPolicy(true);
    }

    public static ExecutorService io() {
        return IO;
    }

    public static ExecutorService sweep() {
        return SWEEP;
    }

    public static ScheduledExecutorService timer() {
        return TIMER;
    }

    /**
     * A pool owned by one server (its connections), for code that must shut its own work down with
     * shutdownNow() when it stops. Bounded at maxThreads, named, daemon, and idle threads time out,
     * so a stopped or idle server holds none.
     */
    public static ExecutorService newServerPool(String name, int maxThreads) {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(maxThreads, maxThreads, 30, TimeUnit.SECONDS,
                new LinkedBlockingQueue<>(256), named(name), logAndDrop(name));
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }

    /** A one-thread scheduler owned by one server (its timeouts), shut down with it. Its thread is a
     *  named daemon. */
    public static ScheduledExecutorService newScheduler(String name) {
        ScheduledThreadPoolExecutor scheduler = new ScheduledThreadPoolExecutor(1, named(name));
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }

    /** One thread, for work that must run in order (a socket's writes). Its thread times out when idle. */
    public static ExecutorService newSerial(String name) {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS,
                new LinkedBlockingQueue<>(), named(name));
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }

    /** Runs a short task on the io pool. */
    public static void run(Runnable task) {
        IO.execute(task);
    }

    /** A running loop: lets its owner wait for it to end or interrupt it, as it would a Thread. */
    public static final class Loop {
        private final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
        private volatile Thread thread;

        public void join(long millis) throws InterruptedException {
            done.await(millis, TimeUnit.MILLISECONDS);
        }

        public void join() throws InterruptedException {
            done.await();
        }

        public void interrupt() {
            Thread t = thread;
            if (t != null) t.interrupt();
        }

        public boolean isAlive() {
            return done.getCount() > 0;
        }
    }

    /**
     * Starts a long-running loop on a pooled thread, named `name` while it runs (thread dumps and
     * logs then say what it is). Returns null if the thread cap was reached and the loop did not
     * start; the caller then closes whatever the loop would have served.
     */
    public static Loop startLoop(String name, Runnable loop) {
        final Loop handle = new Loop();
        try {
            LOOPS.execute(() -> {
                Thread t = Thread.currentThread();
                String previous = t.getName();
                int priority = t.getPriority();
                t.setName(name);
                handle.thread = t;
                try {
                    loop.run();
                } catch (Throwable e) {
                    Log.e(TAG, name + " ended with an error", e);
                } finally {
                    handle.thread = null;
                    Thread.interrupted();
                    t.setName(previous);
                    t.setPriority(priority);
                    resetNativePriority();
                    handle.done.countDown();
                }
            });
            return handle;
        } catch (java.util.concurrent.RejectedExecutionException e) {
            Log.w(TAG, "Thread cap reached; " + name + " did not start");
            handle.done.countDown();
            return null;
        }
    }

    // An audio loop raises its thread to urgent-audio priority; the pooled thread must not keep it.
    private static void resetNativePriority() {
        try {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DEFAULT);
        } catch (Throwable ignored) {
            // Not on Android (local tests): there is no native priority to reset.
        }
    }
}
