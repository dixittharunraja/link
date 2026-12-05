package in.rodix.link;

// The Tauri plugin the WebView talks to (src/bridge/android.ts, through the Rust `link_call` command in
// mobile.rs). It is only the screen's side: the work is done by LinkCore, which runs for the whole
// process with or without a screen. load() starts the core if the service has not yet, and attaches;
// onDestroy detaches. Renderer calls, activity results and permission results are passed to the core.

import app.tauri.annotation.Command;
import app.tauri.annotation.Permission;
import app.tauri.annotation.TauriPlugin;
import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSObject;
import app.tauri.plugin.Plugin;
import android.Manifest;
import android.app.Activity;
import android.webkit.WebView;
import androidx.appcompat.app.AppCompatActivity;

@TauriPlugin(
    permissions = {
        @Permission(
            // Bundled with READ_CALL_LOG: since Android 10, EXTRA_INCOMING_NUMBER is stripped
            // from the phone-state broadcast for apps without it, so caller ID silently breaks
            // (shows "Unknown Caller") even though READ_PHONE_STATE alone is still granted.
            alias = "phoneState",
            strings = { Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_CALL_LOG, Manifest.permission.ANSWER_PHONE_CALLS }
        ),
        @Permission(
            alias = "contacts",
            strings = { Manifest.permission.READ_CONTACTS }
        ),
        @Permission(
            alias = "notifications",
            strings = { "android.permission.POST_NOTIFICATIONS" }
        ),
        // Hosting Audio Relay: AudioPlaybackCaptureConfiguration requires this in addition to the
        // MediaProjection consent dialog (see startAudioSink()).
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        ),
        @Permission(
            alias = "camera",
            strings = { Manifest.permission.CAMERA }
        ),
        // Android 10 only: before "All files access" existed, file browsing (LinkFsServer) needs the
        // legacy storage permissions, declared with maxSdkVersion="29" in the manifest.
        @Permission(
            alias = "storage",
            strings = { Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE }
        ),
        // Locate (LinkLocation): a paired device allowed to may ask where this one is.
        @Permission(
            alias = "location",
            strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }
        ),
        // "Allow all the time": lets Locate take a fix while the phone is locked and Link is closed. Android
        // only grants it after "location" and shows it as a separate settings page, so it is asked for on its own.
        @Permission(
            alias = "backgroundLocation",
            strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }
        )
    }
)
public class LinkPlugin extends Plugin {
    private static final String TAG = "LinkPlugin";

    private final Activity activity;
    private LinkCore core;

    public LinkPlugin(Activity activity) {
        super(activity);
        this.activity = activity;
    }

    @Override
    public void load(WebView webView) {
        try {
            core = LinkCore.ensureStarted(activity);
            core.attach(this);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Could not start Link's core", e);
        }
    }

    @Override
    public void onResume(AppCompatActivity resumedActivity) {
        super.onResume(resumedActivity);
        if (core != null) core.onAppResumed();
    }

    @Override
    public void onDestroy(AppCompatActivity destroyedActivity) {
        // The core keeps running (and connected) in LinkForegroundService; only this screen goes.
        if (core != null) core.detach(this);
        super.onDestroy(destroyedActivity);
    }

    @Command
    public void call(Invoke invoke) {
        if (core != null) core.call(invoke);
        else invoke.reject("Link's core did not start");
    }

    // ---- for LinkCore ----

    Activity activity() {
        return activity;
    }

    void send(String event, JSObject data) {
        trigger(event, data);
    }

    void startActivityForResultFor(Invoke invoke, android.content.Intent intent, String callbackName) {
        startActivityForResult(invoke, intent, callbackName);
    }

    void requestPermissionFor(String alias, Invoke invoke, String callbackName) {
        requestPermissionForAlias(alias, invoke, callbackName);
    }

    app.tauri.PermissionState permissionState(String alias) {
        return getPermissionState(alias);
    }

    // Activity results and permission results are delivered by name to methods on the plugin class,
    // so the features' callbacks are forwarded from here.
    @app.tauri.annotation.ActivityCallback
    private void onFsUploadFilesPicked(Invoke invoke, androidx.activity.result.ActivityResult result) {
        core.remoteFiles.onFsUploadFilesPicked(invoke, result);
    }

    @app.tauri.annotation.ActivityCallback
    private void onFsUploadTreePicked(Invoke invoke, androidx.activity.result.ActivityResult result) {
        core.remoteFiles.onFsUploadTreePicked(invoke, result);
    }

    @app.tauri.annotation.ActivityCallback
    private void onPortalFilesPicked(Invoke invoke, androidx.activity.result.ActivityResult result) {
        core.portal.onPortalFilesPicked(invoke, result);
    }

    @app.tauri.annotation.PermissionCallback
    private void onRecordAudioPermissionResult(Invoke invoke) {
        core.audioSessions.onRecordAudioPermissionResult(invoke);
    }

    @app.tauri.annotation.ActivityCallback
    private void onMediaProjectionResult(Invoke invoke, androidx.activity.result.ActivityResult result) {
        core.audioSessions.onMediaProjectionResult(invoke, result);
    }

    @app.tauri.annotation.PermissionCallback
    private void onRecordAudioPermissionResultMic(Invoke invoke) {
        core.audioSessions.onRecordAudioPermissionResultMic(invoke);
    }

    @app.tauri.annotation.ActivityCallback
    private void onMediaProjectionResultRemoteControl(Invoke invoke, androidx.activity.result.ActivityResult result) {
        core.remoteControl.onMediaProjectionResultRemoteControl(invoke, result);
    }

    @app.tauri.annotation.PermissionCallback
    private void onCameraPermissionResult(Invoke invoke) {
        core.remoteControl.onCameraPermissionResult(invoke);
    }

    @app.tauri.annotation.PermissionCallback
    private void onStoragePermissionResult(Invoke invoke) {
        core.systemSettings.onStoragePermissionResult(invoke);
    }
}
