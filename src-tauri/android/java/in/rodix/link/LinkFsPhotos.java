package in.rodix.link;

import in.rodix.link.security.LinkFsPaths;

import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;

import org.java_websocket.WebSocket;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.ArrayList;
import java.util.List;

// The PC's "Recent photos" strip: a newest-first list and small JPEG thumbnails, read on demand.
// Split from LinkFsServer because it is the one part that needs the media database and the bitmap
// decoder; the rest of the server is plain file I/O.
final class LinkFsPhotos {
    private static final String TAG = "LinkFsServer";

    private final Context context;
    private final LinkFsFileOps files;

    LinkFsPhotos(Context context, LinkFsFileOps files) {
        this.context = context;
        this.files = files;
    }

    private static JSONObject photoJson(File f) throws Exception {
        JSONObject photo = new JSONObject();
        photo.put("path", f.getAbsolutePath());
        photo.put("name", f.getName());
        photo.put("size", f.length());
        photo.put("modified", f.lastModified());
        return photo;
    }

    // An image the PC may list or read: inside the storage roots, a real visible file, an image by extension.
    private boolean isListablePhoto(File f) {
        return f.isFile() && !LinkFsPaths.isHiddenName(f.getName()) && LinkFsPaths.isImageName(f.getName())
            && files.isPathAllowed(f.getAbsolutePath());
    }

    /**
     * Newest photos first. `limit` is capped at 60; `before` (milliseconds, optional) continues after the last photo
     * of the previous page. Reply: { success, photos: [{ path, name, size, modified }] }.
     */
    void handleRecentPhotos(WebSocket conn, String id, int limit, long beforeMs) {
        try {
            int max = LinkFsFrames.clampRecentPhotos(limit);
            List<File> found = new ArrayList<>();
            try (Cursor cursor = context.getContentResolver().query(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    new String[]{MediaStore.Images.Media.DATA},
                    beforeMs > 0 ? MediaStore.Images.Media.DATE_MODIFIED + " < ?" : null,
                    beforeMs > 0 ? new String[]{Long.toString(LinkFsFrames.beforeSeconds(beforeMs))} : null,
                    MediaStore.Images.Media.DATE_MODIFIED + " DESC")) {
                while (cursor != null && cursor.moveToNext() && found.size() < max) {
                    String path = cursor.getString(0);
                    if (path == null) continue;
                    File f = new File(path);
                    if (isListablePhoto(f) && (beforeMs <= 0 || f.lastModified() < beforeMs)) found.add(f);
                }
            } catch (Exception e) {
                // No media access or no such column on this device: fall back to the usual folders below.
                Log.w(TAG, "MediaStore query for recent photos failed", e);
            }
            if (found.isEmpty()) found = scanPhotoFolders(max, beforeMs);

            JSONArray photos = new JSONArray();
            for (File f : found) photos.put(photoJson(f));
            JSONObject resp = new JSONObject();
            resp.put("id", id);
            resp.put("success", true);
            resp.put("photos", photos);
            conn.send(resp.toString());
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage() != null ? e.getMessage() : "Could not list photos");
        }
    }

    // Fallback when the media database has nothing (or cannot be read): the folders photos usually land in.
    private List<File> scanPhotoFolders(int max, long beforeMs) {
        File dcim = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM);
        File pictures = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES);
        File[] folders = {new File(dcim, "Camera"), new File(dcim, "Screenshots"), new File(pictures, "Screenshots"), pictures, dcim};
        List<File> all = new ArrayList<>();
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (File folder : folders) {
            File[] list = folder.listFiles();
            if (list == null) continue;
            for (File f : list) {
                if (isListablePhoto(f) && (beforeMs <= 0 || f.lastModified() < beforeMs) && seen.add(f.getAbsolutePath())) all.add(f);
            }
        }
        java.util.Collections.sort(all, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        return all.size() > max ? new ArrayList<>(all.subList(0, max)) : all;
    }

    /**
     * A small JPEG of one photo, sent as a binary frame like "read". `max` is the longest side (64 to 4096; the strip asks
     * for about 256, a full-size conversion asks for more) and `quality` 30 to 95. Rotation from the photo's EXIF tag is
     * applied, and any format Android can decode (PNG, WebP, HEIC...) comes out as JPEG.
     */
    void handleThumbnail(WebSocket conn, String id, String path, int maxSide, int quality) {
        // Decoded from the checked canonical file, not the raw path (see LinkFsFileOps.resolve).
        File f = files.resolve(path);
        if (f == null || !isListablePhoto(f)) {
            LinkFsReplies.sendError(conn, id, "Not a photo this device can share");
            return;
        }
        Bitmap decoded = null;
        Bitmap scaled = null;
        try {
            int side = LinkFsFrames.clampThumbSide(maxSide);
            int jpegQuality = LinkFsFrames.clampJpegQuality(quality);

            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(f.getPath(), bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                LinkFsReplies.sendError(conn, id, "Cannot decode this image");
                return;
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = LinkFsFrames.sampleSize(bounds.outWidth, bounds.outHeight, side);
            decoded = BitmapFactory.decodeFile(f.getPath(), options);
            if (decoded == null) {
                LinkFsReplies.sendError(conn, id, "Cannot decode this image");
                return;
            }

            float ratio = Math.min(1f, (float) side / Math.max(decoded.getWidth(), decoded.getHeight()));
            Matrix matrix = new Matrix();
            if (ratio < 1f) matrix.postScale(ratio, ratio);
            int rotation = exifRotation(f.getPath());
            if (rotation != 0) matrix.postRotate(rotation);
            scaled = Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), matrix, true);

            ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.JPEG, jpegQuality, jpeg);
            LinkFsReplies.sendBinaryData(conn, id, jpeg.toByteArray());
        } catch (OutOfMemoryError e) {
            LinkFsReplies.sendError(conn, id, "The photo is too large to preview");
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage() != null ? e.getMessage() : "Could not make a thumbnail");
        } finally {
            if (scaled != null && scaled != decoded) scaled.recycle();
            if (decoded != null) decoded.recycle();
        }
    }

    private static int exifRotation(String path) {
        try {
            int orientation = new android.media.ExifInterface(path).getAttributeInt(
                    android.media.ExifInterface.TAG_ORIENTATION, android.media.ExifInterface.ORIENTATION_NORMAL);
            if (orientation == android.media.ExifInterface.ORIENTATION_ROTATE_90) return 90;
            if (orientation == android.media.ExifInterface.ORIENTATION_ROTATE_180) return 180;
            if (orientation == android.media.ExifInterface.ORIENTATION_ROTATE_270) return 270;
        } catch (Exception noExif) {
            // Formats without EXIF (PNG screenshots, for one) simply stay as they are.
        }
        return 0;
    }
}
