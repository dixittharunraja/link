package in.rodix.link;

import android.content.Context;
import android.net.Uri;

/** A file the browser portal offers for download (LinkWebShare), described from its content URI. */
public final class LinkPortalEntry {
    final String id;
    final String name;
    final long size; // -1 when unknown
    final Uri uri;

    LinkPortalEntry(String id, String name, long size, Uri uri) {
        this.id = id;
        this.name = name;
        this.size = size;
        this.uri = uri;
    }

    public static LinkPortalEntry describe(Context context, Uri uri, int index) {
        String name = null;
        long size = -1;
        try (android.database.Cursor cursor = context.getContentResolver().query(uri,
                new String[]{android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int n = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                int s = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE);
                if (n >= 0 && !cursor.isNull(n)) name = cursor.getString(n);
                if (s >= 0 && !cursor.isNull(s)) size = cursor.getLong(s);
            }
    } catch (Exception ignored) {
        // The provider gave no metadata; the defaults (uri name, unknown size) are used.
    }
        if (name == null || name.trim().isEmpty()) name = uri.getLastPathSegment();
        if (name == null || name.trim().isEmpty()) name = "file";
        return new LinkPortalEntry(Integer.toString(index), name, size, uri);
    }
}
