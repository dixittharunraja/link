package in.rodix.link;

import android.util.Log;

import org.java_websocket.WebSocket;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

// Reply shapes of the file server protocol, shared by the request handlers, the photo handlers and
// the permission check, so every reply is built one way ({ id, success, error? } text, or the binary
// frame of LinkFsFrames) and matches what core/fs_client.rs and LinkFsClient parse.
final class LinkFsReplies {
    private LinkFsReplies() {}

    private static final String TAG = "LinkFsServer";

    static byte[] binaryHeader(String id) throws Exception {
        JSONObject header = new JSONObject();
        header.put("id", id);
        header.put("success", true);
        return header.toString().getBytes(StandardCharsets.UTF_8);
    }

    static void sendBinaryData(WebSocket conn, String id, byte[] data) {
        try {
            conn.send(LinkFsFrames.binaryFrame(binaryHeader(id), data));
        } catch (Exception e) {
            Log.e(TAG, "Error sending binary packet", e);
        }
    }

    static void sendError(WebSocket conn, String id, String errorMsg) {
        try {
            JSONObject resp = new JSONObject();
            resp.put("id", id);
            resp.put("success", false);
            resp.put("error", errorMsg);
            conn.send(resp.toString());
        } catch (Exception e) {
            Log.e(TAG, "Error sending error response", e);
        }
    }

    /** `success` is not always true: create/delete/rename report the file system's own result. */
    static void sendResult(WebSocket conn, String id, boolean success) throws Exception {
        JSONObject resp = new JSONObject();
        resp.put("id", id);
        resp.put("success", success);
        conn.send(resp.toString());
    }
}
