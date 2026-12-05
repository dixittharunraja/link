package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.crypto.LinkGuestCode;

// Portal Mode, Android side: a TLS WebSocket server implementing the wire protocol of desktop's
// core/portal.rs. After admission (PIN confirmation for unknown guests, immediate for paired
// devices), each file is a {"type":"file-info"} message followed by binary frames totalling
// `size` bytes; {"type":"received"} acknowledges a completed batch. The same connection also
// carries batch-info and the downloads-available/request-download messages for pulling files
// from this device. Admitted peers are never added to the paired-device mesh.
//
// Received files are written sequentially to <external storage>/Link/Downloads/<relative path> and then
// passed to the media scanner so they show up in file managers.

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Log;

import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.DefaultSSLWebSocketServerFactory;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.ByteChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.SocketChannel;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLPeerUnverifiedException;

public class LinkFileTransferServer extends WebSocketServer {
    private static final String TAG = "LinkFileTransferServer";
    private static final long GUEST_CONFIRM_TIMEOUT_MS = 30000;
    private static final long MAX_FILE_BYTES = 100L * 1024 * 1024 * 1024 * 1024; // 100TB (effectively no limit)

    public interface Listener {
        void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName);
        void onConnectionAdmitted(String connId, String deviceName);
        void onConnectionClosed(String connId);
        void onPeerFilesChanged(String connId, org.json.JSONArray files);
        void onTransferStarted(String connId, String name, long size);
        void onTransferProgress(String connId, long received, long size);
        void onTransferComplete(String connId, String destPath);
        void onFileStarted(int fileIndex, int fileCount, String name);
        void onSendProgress(long sent, long total);
        void onSendComplete();
        void onError(String message);
    }

    private static class TokenEntry {
        final String deviceId;
        final String deviceName;
        TokenEntry(String deviceId, String deviceName) {
            this.deviceId = deviceId;
            this.deviceName = deviceName;
        }
    }

    private static class PendingGuest {
        final WebSocket conn;
        final String pin;
        final ScheduledFuture<?> timeoutFuture; // null for a trusted guest admitted without a PIN
        final String remoteAddress;
        final String deviceName;
        PendingGuest(WebSocket conn, String pin, ScheduledFuture<?> timeoutFuture, String remoteAddress, String deviceName) {
            this.conn = conn;
            this.pin = pin;
            this.timeoutFuture = timeoutFuture;
            this.remoteAddress = remoteAddress;
            this.deviceName = deviceName;
        }
    }

    private static class ActiveTransfer {
        final String name;
        final long size;
        long received;
        final OutputStream out;
        // Destination path reported to onTransferComplete; the UI treats it as a display string.
        final String destDisplay;
        // Always null: files are written directly to the filesystem, not through MediaStore.
        final Uri mediaStoreUri;
        ActiveTransfer(String name, long size, OutputStream out, String destDisplay, Uri mediaStoreUri) {
            this.name = name;
            this.size = size;
            this.out = out;
            this.destDisplay = destDisplay;
            this.mediaStoreUri = mediaStoreUri;
        }
    }

    /** Files announced by batch-info versus received on a connection. No entry means a single
     *  file (no batch-info sent) or a finished batch. */
    private static class BatchState {
        int expected;
        int received;
        BatchState(int expected) {
            this.expected = expected;
        }
    }
    private final Map<WebSocket, BatchState> batchStates = new ConcurrentHashMap<>();

    private final Context context;
    private final Listener listener;
    private final ExecutorService executor = LinkExecutors.newServerPool("link-file-transfer-server", 16);
    private final ScheduledExecutorService scheduler = LinkExecutors.newScheduler("link-file-transfer-server-timer");

    private final Map<String, TokenEntry> validTokens = new ConcurrentHashMap<>();
    private final Map<String, PendingGuest> pendingGuests = new ConcurrentHashMap<>();
    private final Map<String, WebSocket> admittedConnections = new ConcurrentHashMap<>();
    private final Map<String, String> admittedDeviceNames = new ConcurrentHashMap<>();
    private final Map<WebSocket, String> connIds = new ConcurrentHashMap<>();
    private final java.util.Map<WebSocket, String> guestTokens = new java.util.concurrent.ConcurrentHashMap<>();
    private final Map<WebSocket, byte[]> peerKeysByConn = new ConcurrentHashMap<>();
    // The guest code of each connection's TLS session, exported once the handshake is done (see LinkGuestCode).
    private final Map<WebSocket, String> guestCodesByConn = new ConcurrentHashMap<>();
    private final Map<WebSocket, String> remoteAddrByConn = new ConcurrentHashMap<>();
    private final Map<String, SSLEngine> pendingEngines = new ConcurrentHashMap<>();
    private final java.util.Set<WebSocket> firstMessageHandled = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private final Map<WebSocket, ActiveTransfer> activeTransfers = new ConcurrentHashMap<>();

    public static class SharedFileEntry {
        public final String id;
        public final String name;
        public final long size;
        public final Uri uri;
        public SharedFileEntry(String id, String name, long size, Uri uri) {
            this.id = id;
            this.name = name;
            this.size = size;
            this.uri = uri;
        }
    }
    private final java.util.List<SharedFileEntry> availableDownloads = new java.util.concurrent.CopyOnWriteArrayList<>();

    public void setAvailableDownloads(Context context, java.util.List<Uri> uris) {
        availableDownloads.clear();
        android.content.ContentResolver resolver = context.getContentResolver();
        for (Uri uri : uris) {
            String name = "file";
            long size = 0;
            try (android.database.Cursor cursor = resolver.query(uri, null, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                    int sizeIdx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE);
                    if (nameIdx >= 0) name = cursor.getString(nameIdx);
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx);
                }
            } catch (Exception ignored) {
                // The provider gave no metadata; the defaults above (uri name, unknown size) are used.
            }
            availableDownloads.add(new SharedFileEntry("file-" + java.util.UUID.randomUUID().toString().substring(0, 8), name, size, uri));
        }
        broadcastDownloadsAvailable();
    }

    private void broadcastDownloadsAvailable() {
        try {
            org.json.JSONArray arr = new org.json.JSONArray();
            for (SharedFileEntry entry : availableDownloads) {
                org.json.JSONObject item = new org.json.JSONObject();
                item.put("id", entry.id);
                item.put("name", entry.name);
                item.put("size", entry.size);
                arr.put(item);
            }
            org.json.JSONObject packet = new org.json.JSONObject();
            packet.put("type", "downloads-available");
            packet.put("files", arr);
            String text = packet.toString();
            for (WebSocket ws : admittedConnections.values()) {
                if (ws.isOpen()) {
                    LinkQuiet.bestEffort(() -> ws.send(text));
                }
            }
        } catch (Exception ignored) {
            // Guests may already have gone; the list is re-sent on the next change.
        }
    }

    public void requestDownload(String connId, String fileId) {
        WebSocket ws = admittedConnections.get(connId);
        if (ws != null && ws.isOpen()) {
            LinkQuiet.bestEffort(() -> ws.send(new JSONObject().put("type", "request-download").put("fileId", fileId).toString()));
        }
    }

    private void handleDownloadRequest(WebSocket conn, String fileId) {
        for (SharedFileEntry entry : availableDownloads) {
            if (entry.id.equals(fileId)) {
                LinkExecutors.startLoop("link-portal-server-download-stream", () -> {
                    sendOneFile(conn, context, entry.uri, 0, 1);
                    LinkQuiet.bestEffort(() -> conn.send(new JSONObject().put("type", "received").toString()));
                    listener.onSendComplete();
                });
                break;
            }
        }
    }

    private void admit(WebSocket conn) {
        String connId = connIds.get(conn);
        if (connId == null) return;
        admittedConnections.put(connId, conn);
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending != null && pending.timeoutFuture != null) {
            pending.timeoutFuture.cancel(false);
        }
        String guestName = pending != null ? pending.deviceName : "Guest";
        admittedDeviceNames.put(connId, guestName);
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", "admitted");
            obj.put("deviceName", deviceName);
            conn.send(obj.toString());
        } catch (Exception ignored) {
            // The guest may already have disconnected; nothing to undo.
        }
        if (!availableDownloads.isEmpty()) {
            broadcastDownloadsAvailable();
        }
        listener.onConnectionAdmitted(connId, guestName);
    }

    public void acceptGuest(String connId) {
        PendingGuest pending = pendingGuests.get(connId);
        if (pending != null && pending.conn != null && pending.conn.isOpen()) {
            admit(pending.conn);
        }
    }

    public void rejectGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending != null) {
            if (pending.timeoutFuture != null) pending.timeoutFuture.cancel(false);
            LinkQuiet.close(pending.conn, 4007, "rejected by host");
        }
    }

    public String getPendingGuestRemoteAddress(String connId) {
        PendingGuest pending = pendingGuests.get(connId);
        return pending != null ? pending.remoteAddress : null;
    }

    public String getPendingGuestDeviceName(String connId) {
        PendingGuest pending = pendingGuests.get(connId);
        return (pending != null && pending.deviceName != null && !pending.deviceName.trim().isEmpty()) ? pending.deviceName : "Guest";
    }


    // Applies the app-wide blocklist to the connecting IP and, for token joins, the device ID.
    public interface BlockChecker {
        boolean isBlocked(String idOrIp);
    }
    private final BlockChecker blockChecker;

    // This device's name, sent in "admitted" so the sender can show who it is connected to.
    private final String deviceName;

    public LinkFileTransferServer(Context context, X509Certificate cert, PrivateKey key, int port, String deviceName, Listener listener) throws Exception {
        this(context, cert, key, port, deviceName, listener, idOrIp -> false);
    }

    public LinkFileTransferServer(Context context, X509Certificate cert, PrivateKey key, int port, String deviceName, Listener listener, BlockChecker blockChecker) throws Exception {
        super(new InetSocketAddress(port));
        // The Web Portal may have just released this port; without this the bind fails with "Address already in use".
        setReuseAddr(true);
        // Application context: this object outlives the activity in a static field (see its owner).
        this.context = context.getApplicationContext();
        this.deviceName = deviceName;
        this.listener = listener;
        this.blockChecker = blockChecker;

        SSLContext sslContext = LinkPinning.context(cert, key, LinkPinning.presented());
        setWebSocketFactory(new LinkTlsWsFactory(sslContext, pendingEngines, false));
        setConnectionLostTimeout(20);
    }

    /** True while a file is being received. The server itself stays up between batches. */
    public boolean hasActiveTransfer() {
        return !activeTransfers.isEmpty();
    }

    public boolean hasConnectedPeers() {
        return !admittedConnections.isEmpty();
    }

    public Map.Entry<String, String> getConnectedPeer() {
        for (Map.Entry<String, WebSocket> entry : admittedConnections.entrySet()) {
            if (entry.getValue().isOpen()) {
                String name = admittedDeviceNames.get(entry.getKey());
                return new java.util.AbstractMap.SimpleEntry<>(entry.getKey(), name != null ? name : "Peer");
            }
        }
        return null;
    }

    /** The files staged for the connected device to download, so a reopened screen can show them again. */
    public java.util.List<SharedFileEntry> stagedFiles() {
        return new java.util.ArrayList<>(availableDownloads);
    }

    /** Closes one admitted connection (the host's Disconnect button); onClose reports it to the listener. */
    public void disconnectConnection(String connId) {
        WebSocket conn = admittedConnections.get(connId);
        if (conn != null) {
            try {
                conn.close();
            } catch (Exception ignored) {
                // The connection is already closing; this only makes sure it is.
            }
        }
    }

    public java.util.List<String> getAdmittedConnectionIds() {
        return new java.util.ArrayList<>(admittedConnections.keySet());
    }

    private static final int CHUNK_SIZE = 262144; // 256KB chunks

    public void sendFiles(String connId, Context context, java.util.List<Uri> fileUris) {
        WebSocket conn = admittedConnections.get(connId);
        if (conn == null || !conn.isOpen()) {
            listener.onError("Not connected");
            return;
        }
        try {
            conn.send(new JSONObject().put("type", "batch-info").put("count", fileUris.size()).toString());
        } catch (Exception e) {
            listener.onError("Failed to send batch-info: " + e.getMessage());
            return;
        }
        for (int i = 0; i < fileUris.size(); i++) {
            if (!conn.isOpen()) {
                listener.onError("Connection closed mid-transfer");
                return;
            }
            String name = sendOneFile(conn, context, fileUris.get(i), i, fileUris.size());
            if (name == null) return;
        }
    }

    private String sendOneFile(WebSocket conn, Context context, Uri fileUri, int fileIndex, int fileCount) {
        android.content.ContentResolver resolver = context.getContentResolver();
        String name = "file";
        long size = -1;
        try (android.database.Cursor cursor = resolver.query(fileUri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                int sizeIdx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE);
                if (nameIdx >= 0) name = cursor.getString(nameIdx);
                if (sizeIdx >= 0) size = cursor.getLong(sizeIdx);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to query file metadata, proceeding with defaults", e);
        }

        if (size < 0) {
            listener.onError("Could not determine file size");
            return null;
        }

        listener.onFileStarted(fileIndex, fileCount, name);
        try {
            conn.send(new JSONObject().put("type", "file-info").put("name", name).put("size", size).toString());
        } catch (Exception e) {
            listener.onError("Failed to send file-info: " + e.getMessage());
            return null;
        }

        long total = size;
        long sent = 0;
        try (java.io.InputStream in = resolver.openInputStream(fileUri)) {
            if (in == null) {
                listener.onError("Failed to open file for reading");
                return null;
            }
            byte[] buffer = new byte[CHUNK_SIZE];
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (!conn.isOpen()) {
                    listener.onError("Connection closed mid-transfer");
                    return null;
                }
                byte[] chunk = read == buffer.length ? buffer : java.util.Arrays.copyOf(buffer, read);
                conn.send(chunk);
                sent += read;
                listener.onSendProgress(sent, total);
            }
        } catch (Exception e) {
            listener.onError("Failed to read/send file: " + e.getMessage());
            return null;
        }
        return name;
    }

    @Override
    public void onOpen(WebSocket conn, ClientHandshake handshake) {
        try {
            java.lang.reflect.Method getSocketMethod = conn.getClass().getMethod("getSocket");
            java.net.Socket socket = (java.net.Socket) getSocketMethod.invoke(conn);
            if (socket != null) socket.setTcpNoDelay(true);
        } catch (Exception ignored) {
            // Not a plain socket (or no such method): Nagle stays on, which only adds latency.
        }

        SocketAddress addr = conn.getRemoteSocketAddress();
        SSLEngine engine = addr != null ? pendingEngines.remove(addr.toString()) : null;
        byte[] peerPublicKeyDer;
        try {
            if (engine == null) throw new SSLPeerUnverifiedException("no engine for connection");
            peerPublicKeyDer = LinkPinning.peerLeaf(engine.getSession()).getPublicKey().getEncoded();
        } catch (SSLPeerUnverifiedException e) {
            conn.close(4001, "no client certificate presented");
            return;
        } catch (Exception e) {
            conn.close(4002, "invalid certificate");
            return;
        }

        String remoteAddress = addr != null ? addr.toString() : "unknown";
        if (blockChecker.isBlocked(remoteAddress)) {
            conn.close(4010, "blocked");
            return;
        }

        String presentedToken = LinkGuestAccess.tokenFromDescriptor(handshake.getResourceDescriptor());
        if (presentedToken != null) guestTokens.put(conn, presentedToken);

        String connId = UUID.randomUUID().toString();
        connIds.put(conn, connId);
        peerKeysByConn.put(conn, peerPublicKeyDer);
        String guestCode = LinkGuestCode.of(engine);
        if (guestCode != null) guestCodesByConn.put(conn, guestCode);
        remoteAddrByConn.put(conn, remoteAddress);
    }

    @Override
    public void onMessage(WebSocket conn, String message) {
        if (activeTransfers.containsKey(conn)) return; // ignore stray text after file-info
        if (!firstMessageHandled.add(conn)) {
            // Later text messages (file-info etc.) are handled synchronously: binary chunks
            // follow file-info immediately, so activeTransfers must be populated before the next
            // onMessage(ByteBuffer) callback for this connection.
            handleFileInfo(conn, message);
            return;
        }
        executor.execute(() -> handleFirstMessage(conn, message));
    }

    private void handleFirstMessage(WebSocket conn, String message) {
        String connId = connIds.get(conn);
        if (connId == null) return;

        JSONObject msg;
        try {
            msg = new JSONObject(message);
        } catch (Exception e) {
            conn.close(4003, "malformed join message");
            return;
        }

        String type = msg.optString("type", "");
        if ("join-token".equals(type)) {
            String token = msg.optString("token", null);
            TokenEntry entry = token != null ? validTokens.get(token) : null;
            if (entry == null) {
                conn.close(4005, "invalid or expired token");
                return;
            }
            validTokens.remove(token);
            if (blockChecker.isBlocked(entry.deviceId)) {
                conn.close(4010, "blocked");
                return;
            }
            admit(conn);
        } else if ("join-guest".equals(type)) {
            byte[] peerPublicKeyDer = peerKeysByConn.get(conn);
            String remoteAddress = remoteAddrByConn.get(conn);
            if (peerPublicKeyDer == null) {
                conn.close(4002, "invalid certificate");
                return;
            }
            String deviceName = msg.optString("deviceName", "Guest");
            // A paired device has already been vouched for; only strangers get the PIN prompt.
            LinkTrustStore.TrustedDevice trusted = LinkTrustStore.getInstance(context).findByPublicKey(peerPublicKeyDer);
            if (trusted != null) {
                pendingGuests.put(connId, new PendingGuest(conn, "", null, remoteAddress != null ? remoteAddress : "unknown", deviceName));
                admit(conn);
                return;
            }
            LinkPairingWindow.Admission admission = LinkGuestAccess.admit(getPort(), guestTokens.remove(conn));
            if (LinkGuestAccess.refuses(admission)) {
                if (admission == LinkPairingWindow.Admission.CONFLICT) LinkGuestAccess.reportConflict(deviceName);
                LinkQuiet.close(conn, 4007, "refused");
                return;
            }
            String pin = guestCodesByConn.get(conn);
            if (pin == null) {
                conn.close(4002, "invalid certificate");
                return;
            }
            ScheduledFuture<?> timeoutFuture = scheduler.schedule(() -> {
                pendingGuests.remove(connId);
                LinkQuiet.close(conn, 4006, "confirmation timed out");
            }, GUEST_CONFIRM_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            pendingGuests.put(connId, new PendingGuest(conn, pin, timeoutFuture, remoteAddress != null ? remoteAddress : "unknown", deviceName));
            LinkQuiet.bestEffort(() -> conn.send(new JSONObject().put("type", "pin").put("code", pin).toString()));
            listener.onGuestPinPending(connId, admission == LinkPairingWindow.Admission.QR ? "" : pin, remoteAddress != null ? remoteAddress : "unknown", deviceName);
        } else {
            conn.close(4004, "unknown join type");
        }
    }

    private void handleFileInfo(WebSocket conn, String message) {
        String connId = connIds.get(conn);
        if (connId == null) return;
        JSONObject msg;
        try {
            msg = new JSONObject(message);
        } catch (Exception e) {
            return;
        }
        String type = msg.optString("type", "");
        if ("downloads-available".equals(type)) {
            org.json.JSONArray files = msg.optJSONArray("files");
            if (files != null) listener.onPeerFilesChanged(connId, files);
            return;
        } else if ("request-download".equals(type)) {
            String fileId = msg.optString("fileId", "");
            handleDownloadRequest(conn, fileId);
            return;
        } else if ("batch-info".equals(type)) {
            int count = msg.optInt("count", 0);
            if (count > 0) batchStates.put(conn, new BatchState(count));
            return;
        } else if ("received".equals(type)) {
            listener.onSendComplete();
            return;
        }
        if (!"file-info".equals(type)) return;
        String name = msg.optString("name", "received-file");
        long size = msg.optLong("size", -1);
        if (size < 0 || size > MAX_FILE_BYTES) {
            conn.close(4008, "file too large");
            return;
        }

        // Drop empty, "." and ".." segments so the path cannot escape the save folder.
        String[] parts = name.split("[/\\\\]");
        java.util.List<String> cleanParts = new java.util.ArrayList<>();
        for (String part : parts) {
            if (!part.isEmpty() && !".".equals(part) && !"..".equals(part)) {
                cleanParts.add(part);
            }
        }
        if (cleanParts.isEmpty()) {
            conn.close(4009, "invalid filename");
            return;
        }

        String displayName = cleanParts.get(cleanParts.size() - 1);
        StringBuilder relativeSubdir = new StringBuilder();
        for (int i = 0; i < cleanParts.size() - 1; i++) {
            relativeSubdir.append("/").append(cleanParts.get(i));
        }
        String subPath = relativeSubdir.toString(); // e.g. "/folder/subfolder" or ""

        try {
            ActiveTransfer transfer = openDestination(displayName, subPath, size);
            activeTransfers.put(conn, transfer);
            listener.onTransferStarted(connId, name, size);
        } catch (Exception e) {
            Log.e(TAG, "Failed to open destination file", e);
            conn.close(4009, "failed to open destination file");
        }
    }

    private ActiveTransfer openDestination(String safeName, String relativeSubdir, long size) throws Exception {
        File dir = new File(LinkShare.saveDir(), relativeSubdir);
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File destFile = new File(dir, safeName);
        int counter = 1;
        String base = safeName;
        String ext = "";
        int dot = safeName.lastIndexOf('.');
        if (dot > 0) {
            base = safeName.substring(0, dot);
            ext = safeName.substring(dot);
        }
        while (destFile.exists()) {
            destFile = new File(dir, base + " (" + counter + ")" + ext);
            counter++;
        }
        return new ActiveTransfer(safeName, size, new java.io.FileOutputStream(destFile), destFile.getAbsolutePath(), null);
    }

    private void finishTransfer(ActiveTransfer transfer) throws Exception {
        transfer.out.close();
        android.media.MediaScannerConnection.scanFile(context, new String[]{transfer.destDisplay}, null, null);
    }

    @Override
    public void onMessage(WebSocket conn, ByteBuffer message) {
        // Written synchronously: callbacks for one connection arrive in order, and dispatching
        // to the thread pool could write chunks out of order.
        ActiveTransfer transfer = activeTransfers.get(conn);
        if (transfer == null) return; // binary arrived before file-info — ignore, protocol error
        try {
            byte[] chunk = new byte[message.remaining()];
            message.get(chunk);
            transfer.out.write(chunk);
            transfer.received += chunk.length;

            String connId = connIds.get(conn);
            if (connId != null) listener.onTransferProgress(connId, transfer.received, transfer.size);

            if (transfer.received >= transfer.size) {
                finishTransfer(transfer);
                activeTransfers.remove(conn);
                if (connId != null) listener.onTransferComplete(connId, transfer.destDisplay);

                // Without batch-info the batch is a single file.
                BatchState batch = batchStates.get(conn);
                boolean batchDone = true;
                if (batch != null) {
                    batch.received += 1;
                    batchDone = batch.received >= batch.expected;
                    if (batchDone) batchStates.remove(conn);
                }
                if (batchDone) {
                    LinkQuiet.bestEffort(() -> conn.send(new JSONObject().put("type", "received").toString()));
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to write incoming file chunk", e);
            listener.onError("Failed to write incoming file: " + e.getMessage());
        }
    }

    // wrapChannel() keeps an engine per accepted socket until onOpen() claims it. A socket that fails
    // the TLS or WebSocket handshake never opens, so its entry is dropped here instead of piling up.
    private void forgetEngine(WebSocket conn) {
        SocketAddress addr = conn != null ? conn.getRemoteSocketAddress() : null;
        if (addr != null) pendingEngines.remove(addr.toString());
    }

    @Override
    public void onClose(WebSocket conn, int code, String reason, boolean remote) {
        forgetEngine(conn);
        String connId = connIds.remove(conn);
        if (connId != null) {
            admittedConnections.remove(connId);
            admittedDeviceNames.remove(connId);
            listener.onConnectionClosed(connId);
        }
        guestTokens.remove(conn);
        peerKeysByConn.remove(conn);
        guestCodesByConn.remove(conn);
        remoteAddrByConn.remove(conn);
        firstMessageHandled.remove(conn);
        batchStates.remove(conn);
        ActiveTransfer transfer = activeTransfers.remove(conn);
        if (transfer != null) {
            LinkQuiet.close(transfer.out);
        }
    }

    @Override
    public void onError(WebSocket conn, Exception ex) {
        forgetEngine(conn);
        Log.e(TAG, "Portal Transfer server error", ex);
        listener.onError(ex != null ? ex.getMessage() : "Unknown server error");
    }

    @Override
    public void onStart() {
        Log.i(TAG, "Portal Transfer server started on port " + getPort());
    }

    /** Issues a one-time join token. Currently unused: Portal joins are guest-only on both
     *  platforms. */
    public String issueToken(String deviceId, String deviceName) {
        byte[] randomBytes = new byte[16];
        new SecureRandom().nextBytes(randomBytes);
        StringBuilder sb = new StringBuilder();
        for (byte b : randomBytes) sb.append(String.format("%02x", b));
        String token = sb.toString();
        validTokens.put(token, new TokenEntry(deviceId, deviceName));
        return token;
    }

    @Override
    public void stop() throws InterruptedException {
        for (PendingGuest p : pendingGuests.values()) {
            if (p.timeoutFuture != null) p.timeoutFuture.cancel(false); // null for a trusted guest
            LinkQuiet.close(p.conn, 1000, "receiver stopped");
        }
        pendingGuests.clear();
        validTokens.clear();
        for (ActiveTransfer t : activeTransfers.values()) {
            LinkQuiet.close(t.out);
        }
        activeTransfers.clear();
        batchStates.clear();
        super.stop();
    }
}
