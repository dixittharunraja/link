package `in`.rodix.link

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.storage.StorageManager
import android.provider.MediaStore
import android.provider.OpenableColumns
import uniffi.app_lib.DocumentInfo
import uniffi.app_lib.Storage
import uniffi.app_lib.StorageRoot
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * The phone's storage for the Rust core (core/platform, `Storage`): its volumes, documents other apps share as
 * `content://` URIs (handed over as file descriptors the core owns), the media index and the platform's image
 * decoder (HEIC and the rest). The core calls these off its async threads.
 */
class LinkStorage(context: Context) : Storage {
    private val app = context.applicationContext

    override fun roots(): List<StorageRoot> {
        val primary = Environment.getExternalStorageDirectory()
        val volumes = mutableListOf(primary to "Internal storage")
        File("/storage").listFiles()?.forEach { f ->
            // Removable volumes are named like 1A2B-3C4D; "self" and "emulated" are the primary storage again.
            if (f.isDirectory && f.canRead() && Regex("[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}").matches(f.name)) volumes += f to "SD card"
        }
        return volumes.mapNotNull { (dir, label) ->
            val path = runCatching { dir.canonicalPath }.getOrNull() ?: return@mapNotNull null
            StorageRoot(path, label, dir.totalSpace.toULong(), dir.usableSpace.toULong())
        }
    }

    override fun openDocument(uri: String, write: Boolean): Int? = try {
        app.contentResolver.openFileDescriptor(Uri.parse(uri), if (write) "w" else "r")?.detachFd()
    } catch (e: Exception) {
        android.util.Log.w(TAG, "Could not open a document", e)
        null
    }

    override fun describe(uri: String): DocumentInfo? = try {
        app.contentResolver.query(Uri.parse(uri), arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (!c.moveToFirst()) return@use null
            val name = c.getString(0) ?: return@use null
            DocumentInfo(name, if (c.isNull(1)) null else c.getLong(1).toULong())
        }
    } catch (e: Exception) {
        null
    }

    override fun recentPhotos(limit: UInt, beforeMs: ULong): List<String> {
        val max = limit.toInt()
        val found = mutableListOf<String>()
        try {
            val before = beforeMs.toLong()
            app.contentResolver.query(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.Images.Media.DATA),
                if (before > 0) "${MediaStore.Images.Media.DATE_MODIFIED} < ?" else null,
                if (before > 0) arrayOf((before / 1000).toString()) else null,
                "${MediaStore.Images.Media.DATE_MODIFIED} DESC",
            )?.use { c ->
                while (c.moveToNext() && found.size < max) {
                    val path = c.getString(0) ?: continue
                    val f = File(path)
                    if (f.isFile && (before <= 0 || f.lastModified() < before)) found += path
                }
            }
        } catch (e: Exception) {
            // No media access: the core shows no photos rather than failing.
            android.util.Log.w(TAG, "MediaStore query for recent photos failed", e)
        }
        return found
    }

    override fun thumbnail(path: String, maxPx: UInt, quality: UByte): ByteArray? {
        var decoded: Bitmap? = null
        var scaled: Bitmap? = null
        return try {
            val side = maxPx.toInt()
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(path, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= side) sample *= 2
            decoded = BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
            val ratio = minOf(1f, side.toFloat() / maxOf(decoded.width, decoded.height))
            val matrix = Matrix()
            if (ratio < 1f) matrix.postScale(ratio, ratio)
            val rotation = exifRotation(path)
            if (rotation != 0) matrix.postRotate(rotation.toFloat())
            scaled = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
            ByteArrayOutputStream().also { scaled.compress(Bitmap.CompressFormat.JPEG, quality.toInt(), it) }.toByteArray()
        } catch (e: OutOfMemoryError) {
            null
        } catch (e: Exception) {
            null
        } finally {
            if (scaled != null && scaled !== decoded) scaled.recycle()
            decoded?.recycle()
        }
    }

    override fun mediaSaved(path: String) {
        try {
            MediaScannerConnection.scanFile(app, arrayOf(path), null, null)
        } catch (e: Exception) {
            // Only refreshes the gallery index; the file is saved either way.
        }
    }

    override fun allocatableBytes(path: String): ULong? = try {
        val sm = app.getSystemService(StorageManager::class.java)
        sm?.getAllocatableBytes(sm.getUuidForPath(File(path)))?.toULong()
    } catch (e: Exception) {
        null
    }

    private fun exifRotation(path: String): Int = try {
        when (ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90
            ExifInterface.ORIENTATION_ROTATE_180 -> 180
            ExifInterface.ORIENTATION_ROTATE_270 -> 270
            else -> 0
        }
    } catch (e: Exception) {
        // Formats without EXIF (PNG screenshots) stay as they are.
        0
    }

    companion object {
        private const val TAG = "LinkStorage"

        /** Everything this phone receives or downloads is saved here: <storage>/Link/Downloads. */
        @JvmStatic
        fun saveDir(): File = File(Environment.getExternalStorageDirectory(), "Link/Downloads")
    }
}
