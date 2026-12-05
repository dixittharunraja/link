package in.rodix.link.security;

// The decisions behind LinkDevicePermissions (core/permissions.rs on the desktop): which keys are
// never gated, what an unset key means, and what a newly seeded key gets. Kept off org.json so local
// JVM tests can pin them; the store adapts its JSON object to Flags.

public final class LinkPermissionRules {
    private LinkPermissionRules() {}

    /** One device's stored switches. */
    public interface Flags {
        public boolean has(String key);

        /** The stored value, false when it is not a boolean. */
        public boolean opt(String key);

        /** The stored value; throws when it is not a boolean, which aborts seeding. */
        public boolean get(String key) throws Exception;
    }

    /** Low-risk features are always on and have no toggle; mirrors UNGATED_KEYS in permissions.rs. */
    public static boolean isUngated(String permKey) {
        switch (permKey) {
            case "lock": case "systemvolume": case "mpris": case "presenter":
            case "touchpad": case "flashlight": case "dnd":
                return true;
            default:
                return false;
        }
    }

    /** The everyday features of the Recommended preset; mirrors RECOMMENDED_KEYS in permissions.rs. The powerful
     *  ones (file access, remote input and control, run command, the camera) stay off until turned on. */
    public static boolean isRecommended(String permKey) {
        switch (permKey) {
            case "telephony": case "notification": case "notificationMirroring":
            case "clipboard": case "location": case "joystick":
                return true;
            default:
                return false;
        }
    }

    /** Where a newly trusted device starts: simple controls on, plus the Recommended set when it was paired on this
     *  device (the user is right there and confirms it in the setup step), nothing behind a switch when another
     *  pool member introduced it (the user chooses on this device first). Mirrors defaults_for in permissions.rs. */
    public static boolean startingValue(String permKey, boolean introducedByPool) {
        return isUngated(permKey) || (!introducedByPool && isRecommended(permKey));
    }

    /** Whether a gated feature is allowed: only with a stored "on". A key nobody stored (or one added in a later
     *  version, before seeding catches up) is off, and so is a stored value that is not a boolean, so a corrupt
     *  file fails closed. */
    public static boolean allows(Flags device, String permKey) {
        if (isUngated(permKey)) return true;
        return device != null && device.has(permKey) && device.opt(permKey);
    }

    /** The value a key gets when a device is seeded: what is stored is kept; a key added later starts off unless
     *  it is a simple control. */
    public static boolean seededValue(Flags existing, String key) throws Exception {
        if (existing != null && existing.has(key)) {
            return existing.get(key);
        }
        return isUngated(key);
    }
}
