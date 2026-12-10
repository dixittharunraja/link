package in.rodix.link;

import in.rodix.link.util.LinkExecutors;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Log;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

// Target of the system share sheet. Two ways in, both from the one activity:
//  - a paired device's own tile ("Pixel (Link)", a Direct Share shortcut): sends the files to that device after
//    one tap on a dialog naming it and the files;
//  - the "File Transfer (Link)" tile: opens the app's File Transfer tool with the files staged (MainActivity).
// Transparent: the Rust core opens the files (core/share.rs) before sendFiles returns, while this activity still holds
// the share sheet's URI grant, and carries on after it is gone.
public class ShareActivity extends Activity {
    private static final String TAG = "ShareActivity";
    private static final int MAX_FILES = 500;

    /** Sent to MainActivity with the shared files as ClipData; see MainActivity.handleSharedFiles. */
    static final String ACTION_SHARED_FILES = "in.rodix.link.action.SHARED_FILES";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        List<Uri> uris = acceptableOnly(collectUris(getIntent()));
        if (uris.isEmpty()) {
            toast("Nothing to send — Link shares files, not text");
            finish();
            return;
        }

        // Direct Share: the tapped device's own tile ("Pixel (Link)"). The files go to that device once the user confirms.
        String targetId = LinkShareShortcuts.deviceIdFromShortcut(getIntent().getStringExtra(Intent.EXTRA_SHORTCUT_ID));
        if (targetId != null) {
            LinkDeviceManager dm = LinkProcess.getDeviceManager();
            if (dm == null) {
                toast("Open Link first, then share again");
                finish();
            } else if (dm.hasTrustedPeer(targetId)) {
                uniffi.app_lib.PairedDevice d = dm.paired(targetId);
                begin(uris, targetId, d != null && d.getDeviceName() != null ? d.getDeviceName() : "your device");
            } else {
                uniffi.app_lib.PairedDevice d = dm.paired(targetId);
                toast((d != null ? d.getDeviceName() : "That device") + " isn't connected");
                finish();
            }
            return;
        }

        // The "File Transfer (Link)" tile: continue in the app's own File Transfer tool, with these files staged
        // exactly as if they had been picked there. The grant on the files travels with the ClipData.
        List<Uri> chosen = uris.size() > MAX_FILES ? uris.subList(0, MAX_FILES) : uris;
        ClipData clip = ClipData.newRawUri("shared files", chosen.get(0));
        for (int i = 1; i < chosen.size(); i++) clip.addItem(new ClipData.Item(chosen.get(i)));
        Intent open = new Intent(this, MainActivity.class).setAction(ACTION_SHARED_FILES);
        open.setClipData(clip);
        open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        startActivity(open);
        finish();
    }

    private void toast(String text) {
        Toast.makeText(getApplicationContext(), text, Toast.LENGTH_SHORT).show();
    }

    /** Only other apps' documents (content: URIs); the core refuses Link's own (core/picked.rs) when sent. */
    static List<Uri> acceptableOnly(List<Uri> uris) {
        List<Uri> kept = new ArrayList<>();
        for (Uri uri : uris) {
            if (uri != null && "content".equalsIgnoreCase(uri.getScheme())) kept.add(uri);
            else Log.w(TAG, "Refused a shared item that is not a content: URI");
        }
        return kept;
    }

    /** The confirmation text: up to five names, then how many more; limit > 0 notes that only the first limit
     *  files are sent. */
    static String summary(List<String> names, int total, int limit) {
        StringBuilder sb = new StringBuilder();
        int shown = Math.min(5, names.size());
        for (int i = 0; i < shown; i++) sb.append(names.get(i)).append('\n');
        if (total > shown) sb.append("and ").append(total - shown).append(" more\n");
        if (limit > 0) sb.append("(only the first ").append(limit).append(" files)\n");
        return sb.toString().trim();
    }

    static List<Uri> collectUris(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (intent == null) return uris;
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) uris.addAll(list);
            } else {
                Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) uris.add(one);
            }
            if (uris.isEmpty()) {
                ClipData clip = intent.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri u = clip.getItemAt(i).getUri();
                        if (u != null) uris.add(u);
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not read shared items", e);
        }
        return uris;
    }

    // Any app can start this activity with a device's shortcut id, and the system does not say who
    // did (the referrer can be forged), so a share through the chooser cannot be told from one sent
    // straight here. Every send therefore waits for one tap on a dialog that names the device and the
    // files.
    private void begin(List<Uri> uris, String deviceId, String deviceName) {
        List<Uri> chosen = uris.size() > MAX_FILES ? uris.subList(0, MAX_FILES) : uris;
        LinkExecutors.run(() -> {
            List<String> names = new ArrayList<>();
            for (Uri uri : chosen) names.add(displayName(uri));
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) confirm(chosen, names, deviceId, deviceName, uris.size() > MAX_FILES);
            });
        });
    }

    private void confirm(List<Uri> uris, List<String> names, String deviceId, String deviceName, boolean truncated) {
        final boolean[] sending = {false};
        new android.app.AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Send to " + deviceName + "?")
                .setMessage(summary(names, names.size(), truncated ? MAX_FILES : 0))
                .setPositiveButton("Send", (dialog, which) -> {
                    sending[0] = true;
                    send(uris, deviceId);
                })
                .setNegativeButton("Cancel", null)
                .setOnDismissListener(dialog -> {
                    if (!sending[0]) close();
                })
                .show();
    }

    // This activity stays until the core has opened the files: its grant to read them ends with it.
    private void send(List<Uri> uris, String deviceId) {
        List<String> sources = new ArrayList<>();
        for (Uri uri : uris) sources.add(uri.toString());
        LinkExecutors.run(() -> {
            String message = LinkRustCore.sendFiles(deviceId, sources);
            // Tells the system this device was just used, so it climbs the share sheet's own device row over time.
            if (message == null) LinkShareShortcuts.reportUsed(getApplicationContext(), deviceId);
            runOnUiThread(() -> {
                if (message != null) toast(message);
                close();
            });
        });
    }

    private void close() {
        finish();
        overridePendingTransition(0, 0);
    }

    private String displayName(Uri uri) {
        ContentResolver resolver = getContentResolver();
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        } catch (Exception ignored) {
            // The provider gave no name; the URI's last part stands in.
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "file";
    }
}
