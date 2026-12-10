package in.rodix.link;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;

// Whether this device is a TV (the Rust core owns its identity: core/identity.rs).
public final class LinkIdentity {
    private LinkIdentity() {}

    /** Whether this is a TV. Android TV and Google TV report TV mode; some TVs and TV boxes do not, but still
     *  declare the TV ("leanback") feature, so either counts. The one check used for the device type, the TV
     *  layout and the battery, so they always agree. */
    public static boolean isTv(Context context) {
        try {
            UiModeManager uiModeManager = (UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
            if (uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
                return true;
            }
            android.content.pm.PackageManager pm = context.getPackageManager();
            return pm != null && (pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
                    || pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_TELEVISION));
        } catch (Exception ignored) {
            // Without these services this is not a TV; the phone default stands.
            return false;
        }
    }
}
