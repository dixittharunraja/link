package in.rodix.link;

import android.content.Context;

import app.tauri.plugin.JSObject;

import java.io.File;
import java.util.concurrent.atomic.AtomicInteger;

// Explorer thumbnails: the device's `thumbnail` action, cached on disk by path, size and mtime. Split
// from LinkRemoteFiles because the cache (atomic write, occasional trim) is its own concern. The cache
// is what keeps scrolling a photo folder from re-asking the device for every tile (AGENTS.md: grids
// use ~256 px thumbnails, fetched lazily).
final class LinkRemoteThumbnails {
    private static final int FS_THUMB_SIDE = 256;
    private static final int FS_THUMB_QUALITY = 70;
    private static final int FS_THUMB_CACHE_HIGH = 4000;
    private static final int FS_THUMB_CACHE_LOW = 3000;
    private final AtomicInteger fsThumbWrites = new AtomicInteger();

    /** The image viewer's pictures: its screen-sized preview, up to "Full quality". Larger than this
     *  is more than any screen shows. The phone's page cannot read the loopback stream (release builds
     *  allow no cleartext), so its viewer gets even the full picture this way, re-encoded by the device. */
    private static final int VIEWER_SIDE_LIMIT = 4096;
    private static final int VIEWER_QUALITY = 80;
    private static final int FULL_QUALITY = 90;
    private static final int PREVIEW_SIDE = 1280;

    /** Resolves { dataUrl }. `size` and `mtime` come from the listing, so a cached thumbnail costs no request at all.
     *  A `max` above the grid's side is a viewer picture: made on demand and never kept on disk (AGENTS.md:
     *  previews stay in memory), as the desktop does (core/photos.rs photo_thumbnail). */
    JSObject fetch(Context context, LinkFsClient client, String deviceId, String path, long size, long mtime, int max) throws Exception {
        if (max > FS_THUMB_SIDE) {
            int side = Math.min(max, VIEWER_SIDE_LIMIT);
            org.json.JSONObject args = LinkRemoteFiles.fsArgs(path);
            args.put("max", side);
            args.put("quality", side > PREVIEW_SIDE ? FULL_QUALITY : VIEWER_QUALITY);
            return dataUrl(client.requestData("thumbnail", args));
        }
        return fetch(context, client, deviceId, path, size, mtime);
    }

    private static JSObject dataUrl(byte[] jpeg) {
        JSObject ret = new JSObject();
        ret.put("dataUrl", "data:image/jpeg;base64," + android.util.Base64.encodeToString(jpeg, android.util.Base64.NO_WRAP));
        return ret;
    }

    private JSObject fetch(Context context, LinkFsClient client, String deviceId, String path, long size, long mtime) throws Exception {
        File dir = new File(context.getCacheDir(), "thumbnails");
        File cached = new File(dir, LinkRemotePaths.thumbKey(deviceId, path, size, mtime, FS_THUMB_SIDE) + ".jpg");
        byte[] jpeg = null;
        if (size >= 0 && mtime >= 0 && cached.isFile()) {
            try {
                jpeg = java.nio.file.Files.readAllBytes(cached.toPath());
            } catch (java.io.IOException unreadable) {
                // Trimmed or half-gone cache entry: fetch it from the device again below.
            }
        }
        if (jpeg == null) {
            org.json.JSONObject args = LinkRemoteFiles.fsArgs(path);
            args.put("max", FS_THUMB_SIDE);
            args.put("quality", FS_THUMB_QUALITY);
            jpeg = client.requestData("thumbnail", args);
            if (size >= 0 && mtime >= 0) store(dir, cached, jpeg);
        }
        return dataUrl(jpeg);
    }

    /** Writes through a temp file so a half-written thumbnail is never read, and now and then trims the cache. */
    private void store(File dir, File file, byte[] jpeg) {
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File partial = new File(dir, file.getName() + ".part");
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(partial)) {
            out.write(jpeg);
        } catch (java.io.IOException e) {
            //noinspection ResultOfMethodCallIgnored
            partial.delete();
            return;
        }
        if (!partial.renameTo(file)) {
            //noinspection ResultOfMethodCallIgnored
            partial.delete();
            return;
        }
        if (fsThumbWrites.getAndIncrement() % 200 != 0) return;
        File[] all = dir.listFiles();
        if (all == null || all.length <= FS_THUMB_CACHE_HIGH) return;
        java.util.Arrays.sort(all, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (int i = 0; i < all.length - FS_THUMB_CACHE_LOW; i++) {
            //noinspection ResultOfMethodCallIgnored
            all[i].delete();
        }
    }
}
