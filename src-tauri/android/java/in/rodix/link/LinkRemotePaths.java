package in.rodix.link;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

// Naming rules of the file explorer, free of Android types so the JVM tests can pin them: remote
// paths come from a PC ("C:\Users\...") or a phone ("/storage/..."), so both separators are honoured,
// and local copies never overwrite a file the user already has.
final class LinkRemotePaths {
    private LinkRemotePaths() {}

    /** Joins without doubling the separator a drive root ("C:\") or "/" already ends in. */
    static String join(String parent, String name) {
        return (parent.endsWith("/") || parent.endsWith("\\")) ? parent + name : parent + "/" + name;
    }

    /** The last segment under either separator; empty for a path ending in one (a root). */
    static String baseName(String remotePath) {
        return remotePath.substring(Math.max(remotePath.lastIndexOf('/'), remotePath.lastIndexOf('\\')) + 1);
    }

    /**
     * `dir/fileName`, or "name (1).ext", "name (2).ext"... if taken. A leading dot is part of the
     * name, not an extension, so ".bashrc" becomes ".bashrc (1)".
     */
    static File uniqueDestFile(File dir, String fileName) {
        File destFile = new File(dir, fileName);
        int counter = 1;
        String base = fileName;
        String ext = "";
        int dot = fileName.lastIndexOf('.');
        if (dot > 0) {
            base = fileName.substring(0, dot);
            ext = fileName.substring(dot);
        }
        while (destFile.exists()) {
            destFile = new File(dir, base + " (" + counter + ")" + ext);
            counter++;
        }
        return destFile;
    }

    /**
     * Cache file name of a thumbnail. Size and mtime are part of the key so an edited photo gets a
     * new thumbnail without asking the device; hashing keeps paths (and device ids) out of file names.
     */
    static String thumbKey(String deviceId, String path, long size, long mtime, int side) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(
            (deviceId + "\n" + path + "\n" + size + "\n" + mtime + "\n" + side).getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder();
        for (int i = 0; i < 16; i++) hex.append(String.format(Locale.ROOT, "%02x", digest[i]));
        return hex.toString();
    }
}
