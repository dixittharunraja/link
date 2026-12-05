package in.rodix.link;

import in.rodix.link.security.LinkPolicy;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.util.LinkErrorCode;

import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

// File explorer: browsing a paired device, transfers to and from it, and streaming its media.
// Every request (listings, bytes, thumbnails) goes over LinkFsClient to the device's file server:
// another phone's LinkFsServer or a PC's core/fs_server.rs, which speak one protocol. The only
// control packet is link.fs.request { action: "open" }, answered with the port to connect to. Also
// answers that packet for this phone's own LinkFsServer.
final class LinkRemoteFiles extends LinkFeature {
    LinkRemoteFiles(LinkCore core) {
        super(core);
    }

    @Override
    void registerPackets(java.util.Map<String, LinkCore.PacketHandler> handlers) {
        handlers.put("link.fs.request", this::handleFsRequestPacket);
        handlers.put("link.fs.response", (deviceId, packet) -> handleFsResponsePacket(packet));
    }

    private final java.util.Map<String, LinkFsClient> fsClients = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.Map<String, java.util.function.Consumer<org.json.JSONObject>> pendingFsOpens = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.atomic.AtomicInteger fsRequestCounter = new java.util.concurrent.atomic.AtomicInteger();
    // Runs explorer calls, the files of a folder transfer and the chunks each file keeps in flight.
    private final java.util.concurrent.ExecutorService fsPool = LinkExecutors.newServerPool("link-remote-files", 16);
    // One chunk per read/write request; also the stream server's read size (see LinkFsStreamServer).
    static final int FS_CHUNK_SIZE = 1024 * 1024;
    private static final long FS_OPEN_TIMEOUT_MS = 15_000;
    private final LinkRemoteTransfers transfers = new LinkRemoteTransfers(this, fsPool);
    private final LinkRemoteThumbnails thumbnails = new LinkRemoteThumbnails();

    interface FsOp<T> {
        T run(LinkFsClient client) throws Exception;
    }

    /** Asks the device where its file server listens. Blocking. */
    private int fsServerPort(String deviceId) throws Exception {
        String requestId = "fs-open-" + System.currentTimeMillis() + "-" + fsRequestCounter.getAndIncrement();
        final org.json.JSONObject[] holder = new org.json.JSONObject[1];
        java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        pendingFsOpens.put(requestId, body -> {
            holder[0] = body;
            latch.countDown();
        });
        try {
            org.json.JSONObject body = new org.json.JSONObject();
            body.put("requestId", requestId);
            body.put("action", "open");
            core.deviceManager.sendTo(deviceId, new LinkPacket("link.fs.request", body));
            if (!latch.await(FS_OPEN_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)) {
                throw new Exception("The device did not answer");
            }
        } finally {
            pendingFsOpens.remove(requestId);
        }
        if (!holder[0].optBoolean("success", false)) throw new Exception(holder[0].optString("error", "File access is not available"));
        return holder[0].getJSONObject("result").getInt("port");
    }

    private LinkFsClient fsClient(String deviceId) throws Exception {
        LinkFsClient client = fsClients.get(deviceId);
        if (client != null && !client.isClosed()) return client;
        synchronized (fsClients) {
            client = fsClients.get(deviceId);
            if (client != null && !client.isClosed()) return client;
            int port = fsServerPort(deviceId);
            client = new LinkFsClient(core.deviceManager.remoteAddressOf(deviceId), port,
                core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), core.deviceManager.pinnedFingerprintOf(deviceId));
            fsClients.put(deviceId, client);
            return client;
        }
    }

    /** Runs `op` on the device's file connection. When the connection is gone for good (the device
     *  restarted, or came back on another address) the device is asked again where to connect. */
    <T> T withFs(String deviceId, FsOp<T> op) throws Exception {
        LinkFsClient client = fsClient(deviceId);
        try {
            return op.run(client);
        } catch (java.io.IOException e) {
            fsClients.remove(deviceId, client);
            client.close();
            return op.run(fsClient(deviceId));
        }
    }

    static org.json.JSONObject fsArgs(String path) throws org.json.JSONException {
        org.json.JSONObject args = new org.json.JSONObject();
        args.put("path", path);
        return args;
    }

    /** Runs one explorer call off the bridge thread and resolves it with what `op` returns. */
    private void runFsCall(LinkCall call, FsOp<JSObject> op) {
        String deviceId = call.getString("deviceId");
        if (deviceId == null || core.deviceManager == null) {
            call.reject("Missing deviceId, or not initialized");
            return;
        }
        fsPool.execute(() -> {
            try {
                call.resolve(withFs(deviceId, op));
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "File request failed");
            }
        });
    }

    private static JSObject fsResult(Object value) {
        JSObject ret = new JSObject();
        ret.put("result", value);
        return ret;
    }

    @LinkMethod
    public void fsListRoots(LinkCall call) {
        runFsCall(call, client -> fsResult(client.request("listRoots", null).optJSONArray("roots")));
    }

    /** One page of a folder (`limit` 0: all of it). Resolves { result: entries, hasMore }. */
    @LinkMethod
    public void fsReaddir(LinkCall call) {
        String path = call.getString("path");
        int offset = call.getInt("offset", 0);
        int limit = call.getInt("limit", 0);
        runFsCall(call, client -> {
            org.json.JSONObject args = fsArgs(path);
            args.put("offset", offset);
            args.put("limit", limit);
            org.json.JSONObject reply = client.request("readdir", args);
            JSObject ret = fsResult(reply.optJSONArray("files"));
            ret.put("hasMore", reply.optBoolean("hasMore", false));
            return ret;
        });
    }

    @LinkMethod
    public void fsStat(LinkCall call) {
        String path = call.getString("path");
        runFsCall(call, client -> {
            org.json.JSONObject reply = client.request("stat", fsArgs(path));
            org.json.JSONObject stat = new org.json.JSONObject();
            for (String key : new String[]{"name", "isDirectory", "size", "mtime"}) stat.put(key, reply.opt(key));
            return fsResult(stat);
        });
    }

    @LinkMethod
    public void fsCreateDirectory(LinkCall call) {
        String path = call.getString("path");
        runFsCall(call, client -> {
            org.json.JSONObject args = fsArgs(path);
            args.put("isDirectory", true);
            client.request("create", args);
            return fsResult(true);
        });
    }

    @LinkMethod
    public void fsDelete(LinkCall call) {
        String path = call.getString("path");
        runFsCall(call, client -> {
            client.request("delete", fsArgs(path));
            return fsResult(true);
        });
    }

    @LinkMethod
    public void fsRename(LinkCall call) {
        String path = call.getString("path");
        String newPath = call.getString("newPath");
        runFsCall(call, client -> {
            org.json.JSONObject args = fsArgs(path);
            args.put("newPath", newPath);
            client.request("rename", args);
            return fsResult(true);
        });
    }

    /** A small JPEG of an image file on the device, as a data URL (cache rules in LinkRemoteThumbnails). Resolves { dataUrl }. */
    @LinkMethod
    public void fsThumbnail(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String path = call.getString("path");
        long size = (long) call.getDouble("size", -1);
        long mtime = (long) call.getDouble("mtime", -1);
        // A larger side is the image viewer's preview or its "Full quality" picture.
        int max = (int) call.getDouble("max", 0);
        runFsCall(call, client -> thumbnails.fetch(getContext(), client, deviceId, path, size, mtime, max));
    }

    // ---- Downloads and uploads (the work is in LinkRemoteTransfers) ----

    @LinkMethod
    public void fsDownloadFile(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String remotePath = call.getString("remotePath");
        if (deviceId == null || remotePath == null || core.deviceManager == null) {
            call.reject("Missing deviceId/remotePath, or not initialized");
            return;
        }
        String transferId = "fs-" + System.currentTimeMillis() + "-" + Math.random();
        fsPool.execute(() -> transfers.downloadFsFile(call, deviceId, remotePath, transferId));
    }

    @LinkMethod
    public void fsUploadItem(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String localPath = call.getString("localPath");
        String remoteParentPath = call.getString("remoteParentPath");
        if (deviceId == null || localPath == null || remoteParentPath == null || core.deviceManager == null) {
            call.reject("Missing deviceId/localPath/remoteParentPath, or not initialized");
            return;
        }
        String transferId = "fs-" + System.currentTimeMillis() + "-" + Math.random();
        fsPool.execute(() -> transfers.uploadFsItem(call, deviceId, android.net.Uri.parse(localPath), remoteParentPath, transferId));
    }

    @LinkMethod
    public void fsPickUploadItems(LinkCall call) {
        String mode = call.getString("mode", "file");
        if ("directory".equals(mode)) {
            android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT_TREE);
            startActivityForResult(call.invoke(), intent, "onFsUploadTreePicked");
        } else {
            android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(android.content.Intent.CATEGORY_OPENABLE);
            intent.putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, true);
            intent.setType("*/*");
            startActivityForResult(call.invoke(), intent, "onFsUploadFilesPicked");
        }
    }

    // ===== Media streaming =====
    // One loopback HTTP server for all devices (the deviceId is in the URL), started on first use
    // and kept running, since restarting it would invalidate URLs a player may still be seeking in.

    // Instance-scoped, unlike the static hosting servers: its Source uses this instance's
    // file connections (withFs), so a static server could outlive the instance it serves through.
    private LinkFsStreamServer fsStreamServer;

    private synchronized LinkFsStreamServer ensureStreamServer() throws java.io.IOException {
        if (fsStreamServer == null || !fsStreamServer.isRunning()) {
            fsStreamServer = new LinkFsStreamServer(new LinkFsStreamServer.Source() {
                @Override
                public long size(String deviceId, String path) throws Exception {
                    return withFs(deviceId, client -> client.request("stat", fsArgs(path))).optLong("size", 0);
                }

                @Override
                public byte[] read(String deviceId, String path, long offset, int length) throws Exception {
                    org.json.JSONObject args = fsArgs(path);
                    args.put("offset", offset);
                    args.put("length", length);
                    return withFs(deviceId, client -> client.requestData("read", args));
                }
            });
            fsStreamServer.start();
        }
        return fsStreamServer;
    }

    @LinkMethod
    public void fsGetStreamUrl(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String remotePath = call.getString("remotePath");
        if (deviceId == null || remotePath == null || core.deviceManager == null) {
            call.reject("Missing deviceId/remotePath, or not initialized");
            return;
        }
        try {
            LinkFsStreamServer server = ensureStreamServer();
            JSObject ret = new JSObject();
            ret.put("url", server.buildUrl(deviceId, remotePath));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not start stream server: " + e.getMessage());
        }
    }

    private static final String VLC_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=org.videolan.vlc";

    /** Opens a stream URL in the user's app for that media type. Only loopback URLs minted by this
     *  app are accepted; ACTION_VIEW on an arbitrary URL would let the web layer launch any
     *  registered handler. */
    @LinkMethod
    public void openExternal(LinkCall call) {
        String url = call.getString("url");
        // VLC's Play Store page (offered when no app can play a file) and Locate's "Open in Maps"
        // link, checked to the exact shape (numbers only) by LinkPolicy.isMapLink. Android opens
        // them in the Play Store / a maps app or the browser.
        if (VLC_PLAY_STORE_URL.equals(url) || LinkPolicy.isMapLink(url)) {
            try {
                android.content.Intent store = new android.content.Intent(
                    android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url));
                store.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(store);
                call.resolve();
            } catch (Exception e) {
                call.reject("Could not open the Play Store: " + e.getMessage());
            }
            return;
        }
        if (url == null || !url.startsWith("http://127.0.0.1:")) {
            call.reject(LinkErrorCode.REFUSED, "Refusing to open a non-loopback URL");
            return;
        }
        try {
            android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_VIEW);
            // Without an explicit MIME type Android resolves by the http scheme and offers browsers
            // instead of media players.
            intent.setDataAndType(android.net.Uri.parse(url), LinkFsStreamServer.mimeFor(url));
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK
                | android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject(LinkErrorCode.UNSUPPORTED, "No app available to open this file: " + e.getMessage());
        }
    }

    /** Documents are copied rather than streamed (as in desktop's fs-open-document handler), and
     *  Android viewers mostly refuse http:// anyway. The file is fetched into the app cache and
     *  shared through the manifest's FileProvider (file_paths.xml exposes the cache dir). The
     *  copy is read-only because edits could not reach the peer. */
    @LinkMethod
    public void fsOpenDocument(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String remotePath = call.getString("remotePath");
        if (deviceId == null || remotePath == null || core.deviceManager == null) {
            call.reject("Missing deviceId/remotePath, or not initialized");
            return;
        }
        String transferId = "fs-" + System.currentTimeMillis() + "-" + Math.random();
        fsPool.execute(() -> transfers.openFsDocument(call, deviceId, remotePath, transferId));
    }

    @LinkMethod
    public void fsCancelTransfer(LinkCall call) {
        String transferId = call.getString("transferId");
        if (transferId != null) {
            transfers.cancel(transferId);
            call.resolve();
        } else {
            call.reject("Missing transferId");
        }
    }

    // Called through LinkCore's @ActivityCallback of the same name.
    void onFsUploadFilesPicked(Invoke invoke, androidx.activity.result.ActivityResult result) {
        LinkCall call = invoke != null ? new LinkCall(invoke) : null;
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            call.resolve(new JSObject());
            return;
        }
        android.content.Intent data = result.getData();
        java.util.List<android.net.Uri> uris = new java.util.ArrayList<>();
        if (data.getClipData() != null) {
            android.content.ClipData clip = data.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                android.net.Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        JSArray uriStrings = new JSArray();
        for (android.net.Uri uri : uris) {
            // Not every provider grants persistable access; the pick still works for this upload.
            LinkQuiet.bestEffort(() -> getContext().getContentResolver().takePersistableUriPermission(
                uri, android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION));
            uriStrings.put(uri.toString());
        }
        JSObject ret = new JSObject();
        ret.put("paths", uriStrings);
        call.resolve(ret);
    }

    // Called through LinkCore's @ActivityCallback of the same name.
    void onFsUploadTreePicked(Invoke invoke, androidx.activity.result.ActivityResult result) {
        LinkCall call = invoke != null ? new LinkCall(invoke) : null;
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.resolve(new JSObject());
            return;
        }
        android.net.Uri treeUri = result.getData().getData();
        try {
            getContext().getContentResolver().takePersistableUriPermission(
                treeUri,
                android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION | android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Exception e) {
            // Still usable for this upload, but access is lost once the app restarts.
            android.util.Log.w(TAG, "Could not keep access to the chosen folder", e);
        }
        JSArray uriStrings = new JSArray();
        uriStrings.put(treeUri.toString());
        JSObject ret = new JSObject();
        ret.put("paths", uriStrings);
        call.resolve(ret);
    }

    /** link.fs.request from a paired device: where this phone's file server (LinkFsServer) listens.
     *  Everything else, listings and bytes alike, goes over that server's own connections. */
    private void handleFsRequestPacket(String deviceId, LinkPacket packet) {
        try {
            org.json.JSONObject resp = new org.json.JSONObject();
            resp.put("requestId", packet.body.optString("requestId"));
            String action = packet.body.optString("action");
            if (!LinkDevicePermissions.check(getContext(), deviceId, "fileaccess")) {
                resp.put("success", false);
                resp.put("error", "Permission denied");
            } else if (!"open".equals(action)) {
                resp.put("success", false);
                resp.put("error", "Unknown file-system request: " + action);
            } else if (core.fsServer == null) {
                resp.put("success", false);
                resp.put("error", "The file server is not running");
            } else {
                org.json.JSONObject result = new org.json.JSONObject();
                result.put("port", core.fsServer.getPort());
                resp.put("success", true);
                resp.put("result", result);
            }
            core.effects.send(deviceId, new LinkPacket("link.fs.response", resp));
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not answer a file-system request", e);
        }
    }

    private void handleFsResponsePacket(LinkPacket packet) {
        java.util.function.Consumer<org.json.JSONObject> waiter = pendingFsOpens.remove(packet.body.optString("requestId"));
        if (waiter != null) waiter.accept(packet.body);
    }
}
