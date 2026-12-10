package in.rodix.link;


import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;

public class MainActivity extends TauriActivity {
    private WebView webView;
    // The running activity, for RemoteTyping to offer typed text to the page (null when not in front).
    // Set in onResume and cleared in onPause, so it never outlives the visible activity.
    @android.annotation.SuppressLint("StaticFieldLeak")
    private static volatile MainActivity sForeground;

    // Wry's default back handling walks the WebView's history; Link is a single-page app that
    // routes back itself (see backNav.ts), so the renderer is told instead via 'linkHardwareBack'.
    @Override
    public boolean getHandleBackNavigation() {
        return false;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Before Tauri (super.onCreate): Tauri then runs on the core's runtime.
        LinkRustCore.start(this);
        EdgeToEdge.enable(this);
        super.onCreate(savedInstanceState);

        if (isTv()) {
            // Phones and tablets follow the device orientation (the layout is responsive); a TV is
            // always landscape.
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        }

        // With android:enableOnBackInvokedCallback set (see manifest), back gestures are delivered
        // through OnBackPressedDispatcher callbacks rather than onBackPressed().
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null) {
                    webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('linkHardwareBack'));", null);
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
        handleSharedFiles(getIntent());
    }

    // Files shared to "File Transfer (Link)" (ShareActivity) arrive here, as a new launch or into the running app.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleSharedFiles(intent);
    }

    private void handleSharedFiles(Intent intent) {
        if (intent == null || !ShareActivity.ACTION_SHARED_FILES.equals(intent.getAction())) return;
        // Handled once: a rotation or recreation must not stage the same files again.
        intent.setAction(Intent.ACTION_MAIN);
        ClipData clip = intent.getClipData();
        if (clip == null) return;
        java.util.List<String> uris = new java.util.ArrayList<>();
        for (int i = 0; i < clip.getItemCount(); i++) {
            Uri uri = clip.getItemAt(i).getUri();
            // This activity is exported: anyone can send ACTION_SHARED_FILES here. Only another app's documents
            // are taken; the core refuses Link's own (core/picked.rs) when they are sent.
            if (uri == null || !"content".equalsIgnoreCase(uri.getScheme())) continue;
            try {
                // Only some providers allow it; when they do the files stay readable after this screen is gone.
                getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
                // Only some providers allow a lasting grant; without it the files are read while this screen is open.
            }
            uris.add(uri.toString());
        }
        LinkPlugin.deliverSharedFiles(uris);
    }

    // A TV remote's Back arrives as a key event that the WebView consumes itself (stepping back through
    // its history, which flips tabs behind the app's back). Take it before the WebView sees it and hand
    // it to the renderer like a back gesture.
    @Override
    public boolean dispatchKeyEvent(android.view.KeyEvent event) {
        if (isTv() && event.getKeyCode() == android.view.KeyEvent.KEYCODE_BACK && webView != null) {
            if (event.getAction() == android.view.KeyEvent.ACTION_UP && !event.isCanceled()) {
                webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('linkHardwareBack'));", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private boolean isTv() {
        return LinkIdentity.isTv(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        sForeground = this;
    }

    @Override
    protected void onPause() {
        if (sForeground == this) sForeground = null;
        super.onPause();
    }

    /**
     * Offers remote-input text, Enter or Delete to the page when Link is in front. The page answers true
     * when a text box took it; {@code result} is called on the main thread with that answer. Returns false
     * (and never calls {@code result}) when there is nothing to offer or Link is not in front.
     */
    static boolean offerRemoteInputToPage(String text, String key, android.webkit.ValueCallback<Boolean> result) {
        final MainActivity activity = sForeground;
        final boolean typing = text != null && !text.isEmpty();
        final String upper = key == null ? "" : key.toUpperCase(java.util.Locale.ROOT);
        final boolean editKey = upper.equals("DELETE") || upper.equals("BACKSPACE") || upper.equals("ENTER");
        if (activity == null || activity.webView == null || (!typing && !editKey)) return false;
        final String script = "window.__linkRemoteText ? window.__linkRemoteText("
                + org.json.JSONObject.quote(typing ? text : "") + "," + org.json.JSONObject.quote(typing ? "" : upper) + ") : false";
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() ->
            activity.webView.evaluateJavascript(script, value -> result.onReceiveValue("true".equals(value))));
        return true;
    }

    // ---- System bars ----
    // The app draws edge to edge, but the WebView reports env(safe-area-inset-*) as 0 for the status and
    // navigation bars on many Android versions, so with the three-button bar the page ran under it. The real
    // insets (system bars and display cutout, in CSS pixels) are measured here and handed to the page, which
    // uses them as --inset-top/right/bottom/left (index.css).
    private static volatile int[] sInsets = {0, 0, 0, 0};

    /** The latest system insets in CSS pixels: top, right, bottom, left. */
    static int[] systemInsets() {
        return sInsets.clone();
    }

    private void watchSystemInsets(WebView view) {
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(view, (v, windowInsets) -> {
            androidx.core.graphics.Insets bars = windowInsets.getInsets(
                    androidx.core.view.WindowInsetsCompat.Type.systemBars()
                            | androidx.core.view.WindowInsetsCompat.Type.displayCutout());
            float density = v.getResources().getDisplayMetrics().density;
            int[] next = {
                Math.round(bars.top / density), Math.round(bars.right / density),
                Math.round(bars.bottom / density), Math.round(bars.left / density),
            };
            if (!java.util.Arrays.equals(next, sInsets)) {
                sInsets = next;
                LinkPlugin.systemInsetsChanged(next);
            }
            // The WebView still gets them for its own handling (the keyboard, the display cutout).
            return androidx.core.view.ViewCompat.onApplyWindowInsets(v, windowInsets);
        });
        androidx.core.view.ViewCompat.requestApplyInsets(view);
    }

    @Override
    public void onWebViewCreate(WebView view) {
        webView = view;
        watchSystemInsets(view);
        WebSettings settings = view.getSettings();
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        // Read synchronously by platform.ts (IS_TV) to switch to the 10-foot layout.
        if (isTv()) settings.setUserAgentString(settings.getUserAgentString() + " LinkTV");
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
    }
}
