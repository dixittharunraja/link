package in.rodix.link.security;

import java.io.File;
import java.util.List;
import java.util.Locale;

// The file server's path rules, kept free of Android types so the JVM tests can check them on a
// real temp folder: a paired device names any absolute path, and these decide whether it may be
// touched at all. Only plain Java here; the server does the Android-side enumeration.
public final class LinkFsPaths {
    private LinkFsPaths() {}

    private static final String[] IMAGE_EXTENSIONS = {"jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif"};

    /** A root that cannot be resolved is dropped by the caller rather than allowing everything. */
    public static String canonicalOrNull(File f) {
        try {
            return f.getCanonicalPath();
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * True if the canonicalised path lies inside one of the storage roots. Canonicalising first is
     * what defeats ".." segments and symlinks pointing out of the roots. Fails closed: a null or
     * unresolvable path is denied.
     */
    public static boolean isPathAllowed(String path, List<String> allowedRoots) {
        try {
            return isCanonicalWithinRoots(new File(path).getCanonicalPath(), allowedRoots);
        } catch (Exception e) {
            // Unresolvable path: deny.
        }
        return false;
    }

    /**
     * The canonical File for a client path when it lies inside the roots, else null. File actions
     * use this File, never the raw path: the raw path is what the check resolved, and acting on it
     * would resolve it again, so a symlink swapped in between could point the action elsewhere.
     */
    public static File resolveAllowed(String path, List<String> allowedRoots) {
        if (path == null || path.isEmpty()) return null;
        try {
            File canonical = new File(path).getCanonicalFile();
            return isCanonicalWithinRoots(canonical.getPath(), allowedRoots) ? canonical : null;
        } catch (Exception e) {
            // Unresolvable path: deny.
            return null;
        }
    }

    /**
     * Re-check after a file was opened: whether its path still resolves inside the roots. Between
     * resolveAllowed and the open, a parent folder could have been replaced by a symlink leading out
     * of the roots; the handle would then reach a file outside. Callers close the handle and refuse.
     */
    public static boolean stillWithinRoots(String canonPath, List<String> allowedRoots) {
        String now = canonicalOrNull(new File(canonPath));
        return now != null && now.equals(canonPath) && isCanonicalWithinRoots(now, allowedRoots);
    }

    /** The containment half of isPathAllowed, for a path that is already canonical. */
    public static boolean isCanonicalWithinRoots(String canon, List<String> allowedRoots) {
        for (String root : allowedRoots) {
            if (LinkPolicy.isWithinRoot(canon, root)) {
                return true;
            }
        }
        return false;
    }

    /**
     * An entry of /storage that is a real removable volume. "self" and "emulated" are aliases of
     * the primary storage, which is already served (and named) on its own.
     */
    public static boolean isSecondaryVolumeName(String name) {
        return !name.equals("self") && !name.equals("emulated");
    }

    /** By extension only: decoding every file to find out would be far too slow for a listing. */
    public static boolean isImageName(String name) {
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) return false;
        String ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
        for (String known : IMAGE_EXTENSIONS) {
            if (known.equals(ext)) return true;
        }
        return false;
    }

    /** Dot files are app caches and thumbnails databases, never photos the user took. */
    public static boolean isHiddenName(String name) {
        return name.startsWith(".");
    }
}
