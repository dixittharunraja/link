package in.rodix.link;

import in.rodix.link.util.LinkExecutors;
import in.rodix.link.security.LinkFsPaths;

import android.content.Context;
import android.os.Environment;
import android.util.Log;

import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONObject;

import java.io.File;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;

import javax.net.ssl.SSLContext;

// The phone's file server: connection lifecycle and request routing. The work lives in
// LinkFsAuth (who may connect and act), LinkFsFileOps (file actions), LinkFsPhotos (recent photos and
// thumbnails), LinkFsChannels (shared open handles) and LinkFsPowerLocks (Wi-Fi and wake locks).
public class LinkFsServer extends WebSocketServer {
    private static final String TAG = "LinkFsServer";
    private final ExecutorService executor = LinkExecutors.newServerPool("link-fs-server", 16);

    private final List<String> allowedRoots = new ArrayList<>();
    private final LinkFsChannels channels = new LinkFsChannels(allowedRoots);
    private final LinkFsAuth auth;
    private final LinkFsPowerLocks power;
    private final LinkFsFileOps fileOps;
    private final LinkFsPhotos photos;

    public LinkFsServer(Context context, X509Certificate cert, PrivateKey key, int port) throws Exception {
        super(new InetSocketAddress(port));
        setReuseAddr(true);
        this.auth = new LinkFsAuth(context);

        File primary = Environment.getExternalStorageDirectory();
        allowedRoots.add(LinkFsPaths.canonicalOrNull(primary));
        File storageDir = new File("/storage");
        if (storageDir.exists() && storageDir.isDirectory()) {
            File[] files = storageDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.isDirectory() && f.canRead() && LinkFsPaths.isSecondaryVolumeName(f.getName())) {
                        allowedRoots.add(LinkFsPaths.canonicalOrNull(f));
                    }
                }
            }
        }
        allowedRoots.removeIf(java.util.Objects::isNull);
        this.fileOps = new LinkFsFileOps(allowedRoots, channels);
        this.photos = new LinkFsPhotos(context, fileOps);

        // Only paired devices get past the handshake; LinkFsAuth then works out which one it is.
        SSLContext sslContext = LinkPinning.context(cert, key, LinkPinning.trusted(() -> LinkTrustStore.getInstance(context).fingerprints()));
        setWebSocketFactory(auth.sslFactory(sslContext));

        setConnectionLostTimeout(20);

        this.power = new LinkFsPowerLocks(context);
    }

    @Override
    public void onOpen(WebSocket conn, ClientHandshake handshake) {
        Log.i(TAG, "New WSS FS connection from " + conn.getRemoteSocketAddress());
        try {
            java.lang.reflect.Method getSocketMethod = conn.getClass().getMethod("getSocket");
            java.net.Socket socket = (java.net.Socket) getSocketMethod.invoke(conn);
            if (socket != null) {
                socket.setTcpNoDelay(true);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to optimize socket parameters", e);
        }

        String deviceId = auth.authenticate(conn);
        if (deviceId == null) {
            Log.w(TAG, "Rejecting unauthenticated/untrusted FS connection from " + conn.getRemoteSocketAddress());
            conn.close();
            return;
        }
        auth.bind(conn, deviceId);
        power.onAuthenticatedConnect();
    }

    @Override
    public void onClose(WebSocket conn, int code, String reason, boolean remote) {
        auth.forgetEngine(conn);
        Log.i(TAG, "WSS FS connection closed: " + reason);
        // Rejected connections also reach onClose but were never counted.
        if (auth.unbind(conn)) {
            power.onAuthenticatedDisconnect();
        }
    }

    // Protocol (shared with the PC's core/fs_server.rs, and spoken by LinkFsClient and core/fs_client.rs):
    // text requests { id, action, ... } answered by a text reply { id, success, error?, ...fields } or,
    // for read and thumbnail, a binary reply (int header length, { id, success }, bytes). A write is a
    // binary request (int header length, { id, action: "write", path, offset }, bytes).
    @Override
    public void onMessage(WebSocket conn, String message) {
        power.noteActivity();
        executor.execute(() -> {
            String id = null;
            try {
                JSONObject req = new JSONObject(message);
                id = req.optString("id", null);
                String action = req.optString("action", "");

                if (!auth.checkPermission(conn, id)) return;

                switch (action) {
                    case "listRoots":
                        fileOps.handleListRoots(conn, id);
                        break;
                    case "readdir":
                        fileOps.handleReaddir(conn, id, req.getString("path"), req.optInt("offset", 0), req.optInt("limit", 0));
                        break;
                    case "stat":
                        fileOps.handleStat(conn, id, req.getString("path"));
                        break;
                    case "read":
                        fileOps.handleRead(conn, id, req.getString("path"), req.getLong("offset"), req.getInt("length"));
                        break;
                    case "create":
                        fileOps.handleCreate(conn, id, req.getString("path"), req.getBoolean("isDirectory"));
                        break;
                    case "delete":
                        fileOps.handleDelete(conn, id, req.getString("path"));
                        break;
                    case "rename":
                        fileOps.handleRename(conn, id, req.getString("path"), req.getString("newPath"));
                        break;
                    case "recentPhotos":
                        photos.handleRecentPhotos(conn, id, req.optInt("limit", 30), req.optLong("before", 0));
                        break;
                    case "thumbnail":
                        photos.handleThumbnail(conn, id, req.getString("path"), req.optInt("max", 256), req.optInt("quality", 70));
                        break;
                    default:
                        LinkFsReplies.sendError(conn, id, "Unknown action: " + action);
                }
            } catch (Exception e) {
                Log.e(TAG, "Error parsing message", e);
                if (id != null) {
                    LinkFsReplies.sendError(conn, id, e.getMessage() != null ? e.getMessage() : "Internal FS error");
                }
            }
        });
    }

    @Override
    public void onMessage(WebSocket conn, ByteBuffer blob) {
        power.noteActivity();
        int length = blob.remaining();
        byte[] data = new byte[length];
        blob.get(data);
        ByteBuffer copy = ByteBuffer.wrap(data);

        executor.execute(() -> {
            String id = null;
            try {
                String headerStr;
                try {
                    headerStr = LinkFsFrames.readHeader(copy);
                } catch (LinkFsFrames.MalformedFrame malformed) {
                    Log.e(TAG, "Malformed binary frame: " + malformed.getMessage());
                    return;
                }

                JSONObject req = new JSONObject(headerStr);
                id = req.optString("id", null);
                String action = req.optString("action", "");

                if (!auth.checkPermission(conn, id)) return;

                if ("write".equals(action)) {
                    fileOps.handleWrite(conn, id, req.getString("path"), req.getLong("offset"), copy);
                } else {
                    LinkFsReplies.sendError(conn, id, "Unsupported binary action: " + action);
                }
            } catch (Exception e) {
                Log.e(TAG, "Error handling binary message", e);
                if (id != null) {
                    LinkFsReplies.sendError(conn, id, e.getMessage() != null ? e.getMessage() : "Internal FS error");
                }
            }
        });
    }

    @Override
    public void onError(WebSocket conn, Exception ex) {
        auth.forgetEngine(conn);
        Log.e(TAG, "WSS FS Server error", ex);
    }

    @Override
    public void onStart() {
        Log.i(TAG, "WSS FS Server started on port " + getPort());
    }

    @Override
    public void stop() throws InterruptedException {
        super.stop();
        executor.shutdown();
        channels.stopReaper();
        power.stopTimer();
        channels.closeAll();
        // Release the locks even if clients are still counted, so they cannot leak.
        power.releaseAll();
    }
}
