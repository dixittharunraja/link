package in.rodix.link.security;

// Which shared items Link will read. ShareActivity and MainActivity are exported, so any app can
// hand them a URI, and Link reads it with its own privileges (it holds all-files access and owns a
// FileProvider). Only content: URIs from other apps' providers are accepted:
//  - file: would let the caller name a path in Link's private folder (its keys, its trust store);
//  - Link's own authorities (the FileProvider, the Shizuku provider) would read Link's files on the
//    caller's behalf, since Link needs no grant to read its own provider.
// Kept free of android.net.Uri so local JVM tests can pin it.
public final class LinkShareUris {
    private LinkShareUris() {}

    /** Whether an item shared in with this scheme and authority may be read. ownPackage is the
     *  application id (with any debug suffix), which prefixes every authority Link declares. */
    public static boolean acceptable(String scheme, String authority, String ownPackage) {
        if (scheme == null || !"content".equalsIgnoreCase(scheme)) return false;
        if (authority == null || authority.isEmpty()) return false;
        // A URI can carry a user id ("10@authority"); compare what follows it.
        int at = authority.lastIndexOf('@');
        String bare = (at >= 0 ? authority.substring(at + 1) : authority).toLowerCase(java.util.Locale.ROOT);
        if (bare.isEmpty()) return false;
        if (ownPackage == null || ownPackage.isEmpty()) return true;
        String own = ownPackage.toLowerCase(java.util.Locale.ROOT);
        // Link's authorities all start with the application id; the release id is also a prefix of
        // the debug build's, so both builds are covered whichever is installed.
        String base = own.endsWith(".debug") ? own.substring(0, own.length() - ".debug".length()) : own;
        return !(bare.equals(own) || bare.startsWith(own + ".") || bare.equals(base) || bare.startsWith(base + "."));
    }

    /** The confirmation text: up to five names, then how many more; limit > 0 notes that only the
     *  first limit files are sent. */
    public static String summary(java.util.List<String> names, int total, int limit) {
        StringBuilder sb = new StringBuilder();
        int shown = Math.min(5, names.size());
        for (int i = 0; i < shown; i++) sb.append(names.get(i)).append('\n');
        if (total > shown) sb.append("and ").append(total - shown).append(" more\n");
        if (limit > 0) sb.append("(only the first ").append(limit).append(" files)\n");
        return sb.toString().trim();
    }

    /** acceptable() for an android.net.Uri. */
    public static boolean acceptable(android.net.Uri uri, String ownPackage) {
        return uri != null && acceptable(uri.getScheme(), uri.getEncodedAuthority(), ownPackage);
    }
}
