package in.rodix.link.util;

// The error codes the UI acts on, the same set as ErrorCode in core/error.rs. The UI decides by code and shows
// its own translated text; the English message that goes with it is for the log.
public final class LinkErrorCode {
    public static final String CANCELLED = "cancelled";
    public static final String VERSION = "version";
    public static final String UNSUPPORTED = "unsupported";
    public static final String PERMISSION_DENIED = "permissionDenied";
    public static final String NOT_FOUND = "notFound";
    public static final String REFUSED = "refused";
    public static final String UNREACHABLE = "unreachable";
    public static final String OTHER = "other";

    private LinkErrorCode() {
    }
}
