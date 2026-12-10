package in.rodix.link;

import android.content.pm.ServiceInfo;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

// Runs Link without a screen: it starts the Rust core (the connections, discovery, file server) and
// LinkProcess, and keeps the process alive, so Link works after a reboot (LinkBootReceiver), after Android
// recreates a killed service (START_STICKY), and with the app swiped away from Recents. Without a
// foreground service, Android (and more aggressively, OEM battery managers) kills a backgrounded
// process with no visible Activity, dropping every socket.
//
// It runs as connectedDevice only. A capture adds its own type for exactly as long as it runs
// (beginUse/endUse): mediaProjection for screen or playback capture, microphone for Remote Mic,
// camera for the camera stream, location for one Locate fix. When the last one ends the service
// drops back to connectedDevice. The notification is an ordinary ongoing service notification; if
// the user swipes it away (allowed since Android 13) it stays away until the service has to show
// it again (a capture starting or ending re-posts it with startForeground, as the OS requires).
public class LinkForegroundService extends android.app.Service {
    private static final String TAG = "LinkForegroundService";
    private static final int BASE_TYPE = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;

    // The capture types, as constants so callers need no API check: on Android 10 the camera and
    // microphone types do not exist and are not needed (the while-in-use limits came with 11), so
    // beginUse ignores them there.
    @android.annotation.SuppressLint("InlinedApi")
    static final int TYPE_CAMERA = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
    @android.annotation.SuppressLint("InlinedApi")
    static final int TYPE_MICROPHONE = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
    static final int TYPE_MEDIA_PROJECTION = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
    static final int TYPE_LOCATION = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;

    private static boolean applies(int type) {
        return android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R
                || (type != TYPE_CAMERA && type != TYPE_MICROPHONE);
    }

    private static volatile LinkForegroundService sInstance;
    private static final Handler sMainHandler = new Handler(Looper.getMainLooper());
    // How many running captures hold each extra type, guarded by the class.
    private static final java.util.Map<Integer, Integer> sUses = new java.util.HashMap<>();
    private static volatile boolean sLowLatency;

    private android.app.Notification notification;
    private android.net.wifi.WifiManager.WifiLock lowLatencyLock;
    private int appliedTypes = -1;

    private android.app.Notification activeNotification() {
        if (notification == null) notification = LinkActiveNotification.build(getApplicationContext());
        return notification;
    }

    /** The types the service should run with now. */
    private static synchronized int wantedTypes() {
        int types = BASE_TYPE;
        for (java.util.Map.Entry<Integer, Integer> e : sUses.entrySet()) {
            if (e.getValue() > 0) types |= e.getKey();
        }
        return types;
    }

    /**
     * Adds a foreground type for a capture that is starting, before the capture itself. From another
     * thread it waits (up to two seconds) for the main thread to apply it (Android 14 checks the type when getMediaProjection() or AudioRecord starts).
     * Returns false if the OS refused the type (for example the app is in the background and the
     * type needs a while-in-use permission); the caller may still try, and must call endUse anyway.
     */
    static boolean beginUse(int type) {
        if (!applies(type)) return true;
        synchronized (LinkForegroundService.class) {
            Integer n = sUses.get(type);
            sUses.put(type, n == null ? 1 : n + 1);
        }
        if (Looper.myLooper() == Looper.getMainLooper()) return applyNow();
        java.util.concurrent.FutureTask<Boolean> task = new java.util.concurrent.FutureTask<>(LinkForegroundService::applyNow);
        sMainHandler.post(task);
        try {
            return task.get(2, java.util.concurrent.TimeUnit.SECONDS);
        } catch (Exception e) {
            return false;
        }
    }

    /** Ends what beginUse started; the type is dropped when its last user ends. Any thread. */
    static void endUse(int type) {
        if (!applies(type)) return;
        synchronized (LinkForegroundService.class) {
            Integer n = sUses.get(type);
            if (n == null) return;
            if (n <= 1) sUses.remove(type); else sUses.put(type, n - 1);
        }
        if (Looper.myLooper() == Looper.getMainLooper()) applyNow(); else sMainHandler.post(LinkForegroundService::applyNow);
    }

    private static boolean applyNow() {
        LinkForegroundService service = sInstance;
        if (service == null) return false;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            sMainHandler.post(LinkForegroundService::applyNow);
            return true;
        }
        return service.applyTypes();
    }

    /** Runs startForeground with the wanted types; on refusal falls back to the base type. */
    private boolean applyTypes() {
        int wanted = wantedTypes();
        if (wanted == appliedTypes) return true;
        try {
            startForeground(LinkActiveNotification.ID, activeNotification(), wanted);
            appliedTypes = wanted;
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Foreground types 0x" + Integer.toHexString(wanted) + " refused: " + e);
            if (appliedTypes != BASE_TYPE) {
                try {
                    startForeground(LinkActiveNotification.ID, activeNotification(), BASE_TYPE);
                    appliedTypes = BASE_TYPE;
                } catch (Exception again) {
                    Log.e(TAG, "Could not run as a connected-device service", again);
                }
            }
            return false;
        }
    }

    /** Whether the service is running (LinkProcess starts it only if not). */
    static boolean isRunning() {
        return sInstance != null;
    }

    /** Holds a low-latency Wi-Fi lock while a stream or input session runs (see LinkSessions), and
     *  only then: with nothing streaming, Wi-Fi power saving costs nothing users can notice. */
    static void setLowLatency(boolean on) {
        sLowLatency = on;
        sMainHandler.post(() -> {
            LinkForegroundService service = sInstance;
            if (service != null) service.applyWifiLock();
        });
    }

    private void applyWifiLock() {
        try {
            if (sLowLatency) {
                if (lowLatencyLock == null) {
                    android.net.wifi.WifiManager wifi = (android.net.wifi.WifiManager) getApplicationContext().getSystemService(android.content.Context.WIFI_SERVICE);
                    if (wifi == null) return;
                    lowLatencyLock = wifi.createWifiLock(android.net.wifi.WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "link-session");
                    lowLatencyLock.setReferenceCounted(false);
                }
                if (!lowLatencyLock.isHeld()) lowLatencyLock.acquire();
            } else if (lowLatencyLock != null && lowLatencyLock.isHeld()) {
                lowLatencyLock.release();
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not update the Wi-Fi lock", e);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        try {
            // The same ID as LinkActiveNotification, so this replaces its "Link is active"
            // notification rather than adding a second one.
            startForeground(LinkActiveNotification.ID, activeNotification(), BASE_TYPE);
            appliedTypes = BASE_TYPE;
        } catch (Exception e) {
            // connectedDevice also needs e.g. CHANGE_WIFI_STATE; a mismatch must not crash the app,
            // which then runs without background persistence.
            Log.e(TAG, "Failed to start foreground", e);
            stopSelf();
            return;
        }
        sInstance = this;
        // A capture that began while the service was being created.
        applyTypes();
        applyWifiLock();
        // The Rust core, one per process (LinkRustCore): a second call finds it running.
        LinkRustCore.start(this);
        // The Rust core owns the phone's network (the ports, discovery, connections).
        LinkRustCore.startServices(this);
        // Started by the boot receiver or recreated by Android: the notification and share shortcuts start here.
        LinkProcess.ensureStarted(this);
    }

    @Override
    public int onStartCommand(android.content.Intent intent, int flags, int startId) {
        // If the process is killed under memory pressure, Android recreates the service later.
        return START_STICKY;
    }

    @Override
    public android.os.IBinder onBind(android.content.Intent intent) {
        return null; // Started service, not bound.
    }

    @Override
    public void onTaskRemoved(android.content.Intent rootIntent) {
        // Intentionally does not stop: the service must outlive removal from Recents.
    }

    @Override
    public void onDestroy() {
        if (sInstance == this) sInstance = null;
        if (lowLatencyLock != null && lowLatencyLock.isHeld()) lowLatencyLock.release();
        super.onDestroy();
    }
}
