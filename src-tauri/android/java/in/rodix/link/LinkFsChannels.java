package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.security.LinkFsPaths;

import android.util.Log;

import java.io.File;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

// Open file handles of the file server, split out of LinkFsServer because their locking (the map
// monitors, each handle's monitor, the retired flag) is the delicate part and is easier to keep
// right in one place. The PC writes a file as several concurrent 1MB chunks to the same path, and a
// media player or the drive mount reads one file as many consecutive chunks: one shared FileChannel
// per path with positioned I/O avoids reopening the file for every chunk and leaves no shared file
// pointer to race on. Handles idle for CHANNEL_IDLE_MS are closed so they do not leak.
final class LinkFsChannels {
    private static final String TAG = "LinkFsServer";
    private static final long CHANNEL_IDLE_MS = 5000;

    // Writers and the reaper hold the OpenChannel's monitor while using lastUsed and retired, so a
    // channel is never closed under an in-progress write; a writer that finds it retired retries.
    private static class OpenChannel {
        final FileChannel channel;
        long lastUsed = System.currentTimeMillis();
        boolean retired;
        OpenChannel(FileChannel ch) { this.channel = ch; }
    }

    private final ConcurrentHashMap<String, OpenChannel> writeChannels = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, OpenChannel> readChannels = new ConcurrentHashMap<>();
    private final ScheduledExecutorService channelReaper = LinkExecutors.newScheduler("link-fs-channels-timer");
    // The server's storage roots, for the re-check around every open (see openChecked).
    private final java.util.List<String> allowedRoots;

    LinkFsChannels(java.util.List<String> allowedRoots) {
        this.allowedRoots = allowedRoots;
    }

    // The reaper runs only while some channel is open: the drive stays mounted all day, and a
    // fixed-rate timer would tick every few seconds with nothing to close. Opening a channel arms
    // it; it re-arms itself until the maps are empty.
    private final AtomicBoolean reaperArmed = new AtomicBoolean();

    // Serialized so concurrent chunks for a new path share one channel instead of each opening one.
    private OpenChannel getOrOpenChannel(String canonPath) throws Exception {
        synchronized (writeChannels) {
            OpenChannel oc = writeChannels.get(canonPath);
            if (oc != null) return oc;
            // "rw" creates the file if absent.
            OpenChannel fresh = new OpenChannel(openChecked(canonPath, "rw"));
            writeChannels.put(canonPath, fresh);
            ensureChannelReaper();
            return fresh;
        }
    }

    private OpenChannel getOrOpenReadChannel(String canonPath) throws Exception {
        synchronized (readChannels) {
            OpenChannel oc = readChannels.get(canonPath);
            // A size that no longer matches the path means the file was replaced (another app
            // deleted and rewrote it); the old handle would serve the old bytes.
            if (oc != null && oc.channel.isOpen() && oc.channel.size() == new File(canonPath).length()) return oc;
            if (oc != null) {
                synchronized (oc) { oc.retired = true; }
                LinkQuiet.close(oc.channel);
            }
            OpenChannel fresh = new OpenChannel(openChecked(canonPath, "r"));
            readChannels.put(canonPath, fresh);
            ensureChannelReaper();
            return fresh;
        }
    }

    /**
     * Opens canonPath, refusing when it no longer resolves to itself inside the roots. Checked
     * before the open, so "rw" does not create a file through a swapped-in symlink, and again after,
     * for a swap between the two; a handle that fails the second check is closed unused.
     */
    private FileChannel openChecked(String canonPath, String mode) throws Exception {
        if (!LinkFsPaths.stillWithinRoots(canonPath, allowedRoots)) {
            throw new SecurityException("Path moved outside the shared storage");
        }
        FileChannel channel = new RandomAccessFile(new File(canonPath), mode).getChannel();
        if (!LinkFsPaths.stillWithinRoots(canonPath, allowedRoots)) {
            LinkQuiet.close(channel);
            throw new SecurityException("Path moved outside the shared storage");
        }
        return channel;
    }

    private void ensureChannelReaper() {
        if (!reaperArmed.compareAndSet(false, true)) return;
        try {
            channelReaper.schedule(this::reapIdleChannels, CHANNEL_IDLE_MS, TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.RejectedExecutionException stopped) {
            reaperArmed.set(false);
        }
    }

    private void reapIdleChannels() {
        reaperArmed.set(false);
        reapIdleChannelsOnce();
        if (!writeChannels.isEmpty() || !readChannels.isEmpty()) ensureChannelReaper();
    }

    private void reapIdleChannelsOnce() {
        long now = System.currentTimeMillis();
        for (Map.Entry<String, OpenChannel> e : writeChannels.entrySet()) {
            OpenChannel oc = e.getValue();
            synchronized (oc) {
                if (oc.retired || now - oc.lastUsed <= CHANNEL_IDLE_MS) continue;
                oc.retired = true;
                writeChannels.remove(e.getKey(), oc);
            }
            // force() first so the PC's last chunks are on disk; a failed force skips the close,
            // as before, and the handle is dropped with the map entry.
            LinkQuiet.bestEffort(() -> { oc.channel.force(true); oc.channel.close(); });
            Log.d(TAG, "Closed idle write channel: " + e.getKey());
        }
        for (Map.Entry<String, OpenChannel> e : readChannels.entrySet()) {
            OpenChannel oc = e.getValue();
            synchronized (oc) {
                if (oc.retired || now - oc.lastUsed <= CHANNEL_IDLE_MS) continue;
                oc.retired = true;
                readChannels.remove(e.getKey(), oc);
            }
            LinkQuiet.close(oc.channel);
        }
    }

    /**
     * Fills `frame` from `canon` starting at `offset`. `payloadStart` is where the bytes begin in the
     * frame, so a read retried on a fresh handle overwrites the partial bytes of the failed one.
     */
    void readInto(String canon, ByteBuffer frame, long offset, int payloadStart) throws Exception {
        while (true) {
            OpenChannel oc = getOrOpenReadChannel(canon);
            synchronized (oc) {
                if (oc.retired) continue;
                oc.lastUsed = System.currentTimeMillis();
            }
            try {
                long pos = offset;
                while (frame.hasRemaining()) {
                    int n = oc.channel.read(frame, pos);
                    if (n < 0) break;
                    pos += n;
                }
                break;
            } catch (java.nio.channels.ClosedByInterruptException interrupted) {
                throw interrupted;
            } catch (java.nio.channels.ClosedChannelException closed) {
                // Reaped between lookup and read: reopen and read the chunk again.
                readChannels.remove(canon, oc);
                frame.position(payloadStart);
            }
        }
    }

    /** Positioned writes on the shared channel do not move its file pointer, so concurrent chunks cannot clobber each other's offsets. */
    void writeAt(String canon, ByteBuffer data, long offset) throws Exception {
        while (true) {
            OpenChannel oc = getOrOpenChannel(canon);
            synchronized (oc) {
                if (oc.retired) continue; // reaped after lookup; open a fresh channel
                if (!oc.channel.isOpen()) {
                    // Closed underneath us (e.g. by an interrupt); replace it.
                    oc.retired = true;
                    writeChannels.remove(canon, oc);
                    continue;
                }
                oc.lastUsed = System.currentTimeMillis();
                oc.channel.write(data, offset);
                break;
            }
        }
    }

    /** A cached read handle would keep serving the old file after a write, rename or delete. */
    void closeReadChannel(String path) {
        LinkQuiet.bestEffort(() -> {
            OpenChannel oc = readChannels.remove(new File(path).getCanonicalPath());
            if (oc != null) {
                synchronized (oc) { oc.retired = true; }
                oc.channel.close();
            }
        });
    }

    /** First step of the server's stop: no reap may run while closeAll() empties the maps. */
    void stopReaper() {
        channelReaper.shutdownNow();
    }

    void closeAll() {
        for (Map.Entry<String, OpenChannel> e : writeChannels.entrySet()) {
            FileChannel ch = e.getValue().channel;
            LinkQuiet.bestEffort(() -> { ch.force(true); ch.close(); });
        }
        writeChannels.clear();
        for (Map.Entry<String, OpenChannel> e : readChannels.entrySet()) {
            LinkQuiet.close(e.getValue().channel);
        }
        readChannels.clear();
    }
}
