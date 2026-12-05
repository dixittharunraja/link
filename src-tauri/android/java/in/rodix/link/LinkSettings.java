package in.rodix.link;

import android.content.Context;
import android.content.SharedPreferences;

// App settings stored in SharedPreferences. Android counterpart of core/settings.rs.

public class LinkSettings {
    private static final String PREFS_NAME = "link_prefs";
    private final Context context;
    private final SharedPreferences prefs;

    public boolean discoveryVisibility = false;
    /** "Use Tailscale when away": off by default, because away from the LAN it uses internet data. */
    public boolean remoteTailscale = false;
    /** "Connect over the internet" (LinkInternet); off by default, matching internet_connect on the PC. */
    public boolean internetConnect = false;
    /** The rendezvous service the user chose (their own); empty means the built-in one. */
    public String internetServer = "";

    public LinkSettings(Context context) {
        this.context = context;
        this.prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public void load() {
        discoveryVisibility = prefs.getBoolean("discovery_visibility", false);
        remoteTailscale = prefs.getBoolean("remote_tailscale", false);
        internetConnect = prefs.getBoolean("internet_connect", false);
        internetServer = prefs.getString("internet_server", "");
    }

    public void saveInternetServer(String server) {
        internetServer = server;
        prefs.edit().putString("internet_server", server).apply();
    }

    public void saveInternetConnect(boolean enabled) {
        internetConnect = enabled;
        prefs.edit().putBoolean("internet_connect", enabled).apply();
    }

    public void saveRemoteTailscale(boolean enabled) {
        remoteTailscale = enabled;
        prefs.edit().putBoolean("remote_tailscale", enabled).apply();
    }

    public void saveDiscoveryVisibility(boolean enabled) {
        discoveryVisibility = enabled;
        prefs.edit().putBoolean("discovery_visibility", enabled).apply();
    }

    /** "Start with the phone": on by default, so a paired phone is reachable again after a reboot. */
    static boolean startsAtBoot(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getBoolean("start_at_boot", true);
    }

    static void setStartsAtBoot(Context context, boolean enabled) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().putBoolean("start_at_boot", enabled).apply();
    }
}
