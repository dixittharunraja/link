package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import app.tauri.plugin.Invoke;
import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

// Portal Mode (one-time file transfer to an untrusted/unpaired device).
// The wire protocol matches the desktop (see the header of core/portal.rs). This phone can host a portal
// (startPortalReceive: a TLS WebSocket server that admits a stranger after PIN confirmation and saves what they
// send into Link/Downloads) and can join someone else's portal as a guest (joinPortalGuest). Browsers are served
// by LinkWebShare instead (the Web Portal). LinkFileTransferServer/Client also have a paired-token path, which is
// not wired up here.
final class LinkPortal extends LinkFeature {
    LinkPortal(LinkCore core) {
        super(core);
    }



    // Starting and ending the two portal servers runs under SERVER_LOCK, so two calls cannot both
    // find the port free and start a server each. Server callbacks never take it. The client field
    // is swapped under CLIENT_LOCK, held only for the swap itself: its callbacks also take it, so
    // nothing that waits on the client (disconnect) may run while holding it.
    private static final Object SERVER_LOCK = new Object();
    private static final Object CLIENT_LOCK = new Object();

    /** Clears LinkRuntime.get().portalTransferClient and returns what it held, but only if it holds `expected`
     *  (any client when null), so a late callback from an old client cannot drop a newer one. */
    private static LinkFileTransferClient takePortalClient(LinkFileTransferClient expected) {
        synchronized (CLIENT_LOCK) {
            LinkFileTransferClient current = LinkRuntime.get().portalTransferClient;
            if (current == null || (expected != null && current != expected)) return null;
            LinkRuntime.get().portalTransferClient = null;
            return current;
        }
    }

    /** Multi-select document picker. Returns content:// Uri strings that the renderer passes
     *  back to joinPortalGuest(). */
    @LinkMethod
    public void pickPortalFiles(LinkCall call) {
        android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(android.content.Intent.CATEGORY_OPENABLE);
        intent.putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.setType("*/*");
        startActivityForResult(call.invoke(), intent, "onPortalFilesPicked");
    }

    // Called through LinkCore's @ActivityCallback of the same name.
    void onPortalFilesPicked(Invoke invoke, androidx.activity.result.ActivityResult result) {
        LinkCall call = invoke != null ? new LinkCall(invoke) : null;
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            call.resolve(new JSObject());
            return;
        }
        android.content.Intent data = result.getData();
        java.util.List<android.net.Uri> uris = new java.util.ArrayList<>();
        // Several files come back as ClipData; a single file comes back as getData() instead.
        if (data.getClipData() != null) {
            android.content.ClipData clip = data.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                android.net.Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        // Persist read access: the transient grant can expire before sendFiles() runs, which
        // would fail with a SecurityException.
        JSArray uriStrings = new JSArray();
        for (android.net.Uri uri : uris) {
            // Only some providers allow a lasting grant; without it the file is readable while Link runs.
            LinkQuiet.bestEffort(() -> getContext().getContentResolver().takePersistableUriPermission(
                uri, android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION));
            uriStrings.put(uri.toString());
        }
        JSObject ret = new JSObject();
        ret.put("uris", uriStrings);
        call.resolve(ret);
    }

    // Web Portal: this phone serves a page that any browser on the network can open. The browser asks to join and
    // shows a PIN; the same PIN appears here through the usual guest prompt, and accepting lets it download the staged
    // files and upload into Link/Downloads.
    /** Stops the app-to-app transfer server that holds the portal port. A failure is logged: the port may stay
     *  taken, and the log says why the web page then cannot start. */
    private static void stopTransferServerQuietly() {
        try {
            LinkRuntime.get().portalTransferServer.stop();
        } catch (Exception e) {
            android.util.Log.w("LinkPortal", "Could not stop the transfer server", e);
        }
    }

    private void startPortalWeb(LinkCall call) {
        synchronized (SERVER_LOCK) {
            JSObject ret = new JSObject();
            try {
                if (LinkRuntime.get().portalWebServer == null || !LinkRuntime.get().portalWebServer.isRunning()) {
                    if (LinkRuntime.get().portalTransferServer != null) {
                        // The secure app-to-app server holds the portal port; the page takes its place.
                        stopTransferServerQuietly();
                        LinkRuntime.get().portalTransferServer = null;
                    }
                    java.io.File saveDir = LinkShare.saveDir();
                    LinkWebShare.Listener listener = new LinkWebShare.Listener() {
                        @Override
                        public void onGuestPending(String connId, String pin, String remoteAddress) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("pin", pin);
                            data.put("remoteAddress", remoteAddress);
                            data.put("deviceName", "Browser");
                            LinkCore.emitStatic("portalGuestPinPending", data);
                        }

                        @Override
                        public void onGuestAdmitted(String connId) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("deviceName", "Browser");
                            LinkCore.emitStatic("portalConnectionAdmitted", data);
                        }

                        @Override
                        public void onGuestClosed(String connId) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            LinkCore.emitStatic("portalConnectionClosed", data);
                        }

                        @Override
                        public void onUploadStarted(String connId, String name, long size) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("name", name);
                            data.put("size", size);
                            LinkCore.emitStatic("portalTransferStarted", data);
                        }

                        @Override
                        public void onUploadComplete(String connId, String path) {
                            android.media.MediaScannerConnection.scanFile(getContext(), new String[]{path}, null, null);
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("destPath", path);
                            LinkCore.emitStatic("portalTransferComplete", data);
                        }

                        @Override
                        public void onError(String message) {
                            JSObject data = new JSObject();
                            data.put("message", message);
                            LinkCore.emitStatic("portalError", data);
                        }

                        @Override
                        public void onIdleStopped() {
                            synchronized (SERVER_LOCK) {
                                if (LinkRuntime.get().portalWebServer != null && !LinkRuntime.get().portalWebServer.isRunning()) LinkRuntime.get().portalWebServer = null;
                            }
                            JSObject data = new JSObject();
                            data.put("reason", "idle");
                            LinkCore.emitStatic("portalStopped", data);
                        }
                    };
                    LinkWebShare server;
                    javax.net.ssl.SSLContext tls = core.deviceManager.portalTls();
                    try {
                        server = LinkWebShare.startPortal(getContext(), LinkTransport.PORTAL_TRANSFER_PORT, saveDir, listener, tls);
                    } catch (java.io.IOException busy) {
                        // The portal port is still held (the old server may take a moment to let go): use any free one.
                        server = LinkWebShare.startPortal(getContext(), 0, saveDir, listener, tls);
                    }
                    LinkRuntime.get().portalWebServer = server;
                }
                ret.put("started", true);
                ret.put("port", LinkRuntime.get().portalWebServer.port());
                ret.put("saveDir", LinkShare.SAVE_DIR);
                ret.put("webMode", true);
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to start the Web Portal", e);
                ret.put("started", false);
                ret.put("error", e.getMessage());
            }
            call.resolve(ret);
        }
    }

    // A just-closed server socket can hold its port for a moment; wait (up to ~3 s) until it can be bound again.
    private static void waitForPortFree(int port) {
        for (int i = 0; i < 30; i++) {
            try (java.net.ServerSocket probe = new java.net.ServerSocket()) {
                probe.setReuseAddress(true);
                probe.bind(new java.net.InetSocketAddress(port));
                return;
            } catch (java.io.IOException busy) {
                try { Thread.sleep(100); } catch (InterruptedException e) { Thread.currentThread().interrupt(); return; }
            }
        }
    }

    @LinkMethod
    public void startPortalReceive(LinkCall call) {
        synchronized (SERVER_LOCK) {
            if (call.getBoolean("webMode", false)) {
                startPortalWeb(call);
                return;
            }
            if (LinkRuntime.get().portalWebServer != null) {
                LinkRuntime.get().portalWebServer.stop();
                LinkRuntime.get().portalWebServer = null;
                waitForPortFree(LinkTransport.PORTAL_TRANSFER_PORT);
            }
            if (LinkRuntime.get().portalTransferServer != null) {
                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("port", LinkTransport.PORTAL_TRANSFER_PORT);
                ret.put("saveDir", LinkShare.SAVE_DIR);
                call.resolve(ret);
                return;
            }
            if (core.deviceManager == null) {
                JSObject ret = new JSObject();
                ret.put("started", false);
                ret.put("error", "Not initialized");
                call.resolve(ret);
                return;
            }
            try {
                LinkFileTransferServer server = new LinkFileTransferServer(
                    getContext(), core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), LinkTransport.PORTAL_TRANSFER_PORT,
                    core.myIdentity != null ? core.myIdentity.deviceName : "Device",
                    new LinkFileTransferServer.Listener() {
                        @Override
                        public void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("pin", pin);
                            data.put("remoteAddress", remoteAddress);
                            data.put("deviceName", deviceName);
                            notifyListeners("portalGuestPinPending", data);
                        }
                        @Override
                        public void onConnectionAdmitted(String connId, String deviceName) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("deviceName", deviceName);
                            notifyListeners("portalConnectionAdmitted", data);
                        }
                        @Override
                        public void onConnectionClosed(String connId) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            notifyListeners("portalConnectionClosed", data);
                        }
                        @Override
                        public void onPeerFilesChanged(String connId, org.json.JSONArray files) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("files", files);
                            notifyListeners("portalPeerFilesChanged", data);
                        }
                        @Override
                        public void onTransferStarted(String connId, String name, long size) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("name", name);
                            data.put("size", size);
                            notifyListeners("portalTransferStarted", data);
                        }
                        @Override
                        public void onTransferProgress(String connId, long received, long size) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("received", received);
                            data.put("size", size);
                            notifyListeners("portalTransferProgress", data);
                        }
                        @Override
                        public void onTransferComplete(String connId, String destPath) {
                            JSObject data = new JSObject();
                            data.put("connId", connId);
                            data.put("destPath", destPath);
                            notifyListeners("portalTransferComplete", data);
                        }
                        @Override
                        public void onFileStarted(int fileIndex, int fileCount, String name) {
                            JSObject data = new JSObject();
                            data.put("fileIndex", fileIndex);
                            data.put("fileCount", fileCount);
                            data.put("name", name);
                            notifyListeners("portalFileStarted", data);
                        }
                        @Override
                        public void onSendProgress(long sent, long total) {
                            JSObject data = new JSObject();
                            data.put("sent", sent);
                            data.put("total", total);
                            notifyListeners("portalSendProgress", data);
                        }
                        @Override
                        public void onSendComplete() {
                            notifyListeners("portalSendComplete", new JSObject());
                        }
                        @Override
                        public void onError(String message) {
                            JSObject data = new JSObject();
                            data.put("message", message);
                            notifyListeners("portalError", data);
                        }
                    }, idOrIp -> LinkBlocklist.isBlocked(getContext(), idOrIp));
                server.start();
                LinkRuntime.get().portalTransferServer = server;

                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("port", LinkTransport.PORTAL_TRANSFER_PORT);
                ret.put("saveDir", LinkShare.SAVE_DIR);
                call.resolve(ret);
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to start Portal receive", e);
                JSObject ret = new JSObject();
                ret.put("started", false);
                ret.put("error", e.getMessage());
                call.resolve(ret);
            }
        }
    }

    @LinkMethod
    public void acceptPortalGuest(LinkCall call) {
        LinkWebShare portalWebServer = LinkRuntime.get().portalWebServer;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        String connId = call.getString("connId");
        if (portalTransferServer != null && connId != null) portalTransferServer.acceptGuest(connId);
        if (portalWebServer != null && connId != null) portalWebServer.acceptGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void rejectPortalGuest(LinkCall call) {
        LinkWebShare portalWebServer = LinkRuntime.get().portalWebServer;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        String connId = call.getString("connId");
        if (portalTransferServer != null && connId != null) portalTransferServer.rejectGuest(connId);
        if (portalWebServer != null && connId != null) portalWebServer.rejectGuest(connId);
        call.resolve();
    }

    @LinkMethod
    public void blockPortalGuest(LinkCall call) {
        LinkWebShare portalWebServer = LinkRuntime.get().portalWebServer;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        String connId = call.getString("connId");
        if (portalTransferServer != null && connId != null) {
            String ip = portalTransferServer.getPendingGuestRemoteAddress(connId);
            String name = portalTransferServer.getPendingGuestDeviceName(connId);
            if (ip != null) core.blockUntrustedGuest(ip, name);
            portalTransferServer.rejectGuest(connId);
        }
        if (portalWebServer != null && connId != null) {
            String ip = portalWebServer.pendingAddress(connId);
            if (ip != null) core.blockUntrustedGuest(ip, "Browser");
            portalWebServer.rejectGuest(connId);
        }
        call.resolve();
    }

    /** The host's Disconnect button: ends one connected guest, a browser or an app. */
    @LinkMethod
    public void disconnectPortalConnection(LinkCall call) {
        LinkWebShare portalWebServer = LinkRuntime.get().portalWebServer;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        String connId = call.getString("connId");
        if (connId != null) {
            if (portalWebServer != null) portalWebServer.closeGuest(connId);
            if (portalTransferServer != null) portalTransferServer.disconnectConnection(connId);
        }
        call.resolve();
    }

    @LinkMethod
    public void endPortalReceive(LinkCall call) {
        synchronized (SERVER_LOCK) {
            if (LinkRuntime.get().portalWebServer != null) {
                LinkRuntime.get().portalWebServer.stop();
                LinkRuntime.get().portalWebServer = null;
                waitForPortFree(LinkTransport.PORTAL_TRANSFER_PORT);
            }
            if (LinkRuntime.get().portalTransferServer != null) {
                stopTransferServerQuietly();
                LinkRuntime.get().portalTransferServer = null;
            }
            call.resolve();
        }
    }

    @LinkMethod
    public void joinPortalGuest(LinkCall call) {
        String host = call.getString("host");
        if (core.deviceManager == null) {
            call.resolve();
            return;
        }
        java.util.List<android.net.Uri> fileUris = portalUris(call.getData().optJSONArray("uris"));

        // Web Portal: the staged files are what the browser may download.
        LinkWebShare webServer = LinkRuntime.get().portalWebServer;
        if (webServer != null) {
            if (fileUris.size() > 0) webServer.setEntries(webEntries(fileUris));
            call.resolve();
            return;
        }

        // While hosting with an admitted client, the staged files become its available downloads.
        LinkFileTransferServer transferServer = LinkRuntime.get().portalTransferServer;
        if (transferServer != null && transferServer.getAdmittedConnectionIds().size() > 0) {
            if (fileUris.size() > 0) {
                transferServer.setAvailableDownloads(getContext(), fileUris);
            }
            call.resolve();
            return;
        }

        LinkFileTransferClient existing = LinkRuntime.get().portalTransferClient;
        if (existing != null && existing.isConnected()) {
            if (fileUris.size() > 0) {
                existing.setAvailableDownloads(getContext(), fileUris);
            }
            call.resolve();
            return;
        }

        if (host == null) {
            call.resolve();
            return;
        }

        final LinkFileTransferClient[] self = new LinkFileTransferClient[1];
        LinkFileTransferClient client = new LinkFileTransferClient(getContext(), new LinkFileTransferClient.Listener() {
            @Override
            public void onPinComputed(String pin) {
                JSObject data = new JSObject();
                data.put("pin", pin);
                notifyListeners("portalPinComputed", data);
            }
            @Override
            public void onAdmitted(String receiverDeviceName) {
                JSObject admittedData = new JSObject();
                admittedData.put("deviceName", receiverDeviceName);
                notifyListeners("portalAdmitted", admittedData);
            }
            @Override
            public void onPeerFilesChanged(org.json.JSONArray files) {
                JSObject data = new JSObject();
                data.put("files", files);
                notifyListeners("portalPeerFilesChanged", data);
            }
            @Override
            public void onFileStarted(int fileIndex, int fileCount, String name) {
                JSObject data = new JSObject();
                data.put("fileIndex", fileIndex);
                data.put("fileCount", fileCount);
                data.put("name", name);
                notifyListeners("portalFileStarted", data);
            }
            @Override
            public void onProgress(long sent, long total) {
                JSObject data = new JSObject();
                data.put("sent", sent);
                data.put("total", total);
                notifyListeners("portalSendProgress", data);
            }
            @Override
            public void onComplete() {
                notifyListeners("portalSendComplete", new JSObject());
            }
            @Override
            public void onTransferStarted(String name, long size) {
                JSObject data = new JSObject();
                data.put("connId", "client-conn");
                data.put("name", name);
                data.put("size", size);
                notifyListeners("portalTransferStarted", data);
            }
            @Override
            public void onTransferProgress(long received, long size) {
                JSObject data = new JSObject();
                data.put("connId", "client-conn");
                data.put("received", received);
                data.put("size", size);
                notifyListeners("portalTransferProgress", data);
            }
            @Override
            public void onTransferComplete(String destPath) {
                JSObject data = new JSObject();
                data.put("connId", "client-conn");
                data.put("destPath", destPath);
                notifyListeners("portalTransferComplete", data);
            }
            @Override
            public void onEnded() {
                takePortalClient(self[0]);
                notifyListeners("portalEnded", new JSObject());
            }
            @Override
            public void onClosed(String reason) {
                takePortalClient(self[0]);
                JSObject data = new JSObject();
                data.put("reason", reason);
                notifyListeners("portalClosed", data);
            }
            @Override
            public void onError(String message) {
                JSObject data = new JSObject();
                data.put("message", message);
                notifyListeners("portalError", data);
                takePortalClient(self[0]);
            }
        });
        self[0] = client;
        LinkFileTransferClient old;
        synchronized (CLIENT_LOCK) {
            old = LinkRuntime.get().portalTransferClient;
            LinkRuntime.get().portalTransferClient = client;
        }
        if (old != null) old.disconnect();
        client.connect(host, LinkTransport.PORTAL_TRANSFER_PORT, core.deviceManager.getMyCert(), core.deviceManager.getMyKey(), null, core.myIdentity != null ? core.myIdentity.deviceName : "Guest");
        call.resolve();
    }

    @LinkMethod
    public void leavePortalSend(LinkCall call) {
        LinkFileTransferClient client = takePortalClient(null);
        if (client != null) client.disconnect();
        call.resolve();
    }

    /** Files the user staged, as the screen sends them: plain URI strings or {name, localPath}
     *  objects. Anything unreadable is skipped, and the count is logged so an empty announcement
     *  can be told apart from a list that never arrived. */
    private java.util.List<android.net.Uri> portalUris(org.json.JSONArray items) {
        java.util.List<android.net.Uri> uris = new java.util.ArrayList<>();
        int received = items != null ? items.length() : 0;
        for (int i = 0; i < received; i++) {
            Object item = items.opt(i);
            String raw = item instanceof org.json.JSONObject ? ((org.json.JSONObject) item).optString("localPath", "") : String.valueOf(item);
            if (raw != null && !raw.isEmpty() && !"null".equals(raw)) uris.add(android.net.Uri.parse(raw));
        }
        android.util.Log.i(TAG, "Portal downloads: " + uris.size() + " usable of " + received + " staged");
        return uris;
    }

    private java.util.List<LinkPortalEntry> webEntries(java.util.List<android.net.Uri> uris) {
        java.util.List<LinkPortalEntry> entries = new java.util.ArrayList<>();
        for (int i = 0; i < uris.size(); i++) entries.add(LinkPortalEntry.describe(getContext(), uris.get(i), i));
        return entries;
    }

    @LinkMethod
    public void setPortalDownloads(LinkCall call) {
        LinkFileTransferClient portalTransferClient = LinkRuntime.get().portalTransferClient;
        LinkWebShare portalWebServer = LinkRuntime.get().portalWebServer;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        java.util.List<android.net.Uri> uris = portalUris(call.getData().optJSONArray("files"));
        if (portalWebServer != null) {
            portalWebServer.setEntries(webEntries(uris));
        }
        if (portalTransferServer != null) {
            portalTransferServer.setAvailableDownloads(getContext(), uris);
        }
        if (portalTransferClient != null) {
            portalTransferClient.setAvailableDownloads(getContext(), uris);
        }
        call.resolve();
    }

    @LinkMethod
    public void requestPortalDownload(LinkCall call) {
        LinkFileTransferClient portalTransferClient = LinkRuntime.get().portalTransferClient;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        String fileId = call.getString("fileId");
        if (fileId != null) {
            if (portalTransferServer != null && portalTransferServer.getAdmittedConnectionIds().size() > 0) {
                String connId = portalTransferServer.getAdmittedConnectionIds().get(0);
                portalTransferServer.requestDownload(connId, fileId);
            } else if (portalTransferClient != null && portalTransferClient.isConnected()) {
                portalTransferClient.requestDownload(fileId);
            }
        }
        call.resolve();
    }

    @LinkMethod
    public void getPortalStatus(LinkCall call) {
        LinkFileTransferClient portalTransferClient = LinkRuntime.get().portalTransferClient;
        LinkWebShare portalWebServer = LinkRuntime.get().portalWebServer;
        LinkFileTransferServer portalTransferServer = LinkRuntime.get().portalTransferServer;
        JSObject ret = new JSObject();
        boolean isHost = portalTransferServer != null && portalTransferServer.hasConnectedPeers();
        boolean isGuest = portalTransferClient != null && portalTransferClient.isConnected();
        java.util.Map.Entry<String, String> hostPeer = isHost ? portalTransferServer.getConnectedPeer() : null;
        String guestPeerName = isGuest ? portalTransferClient.getPeerDeviceName() : null;

        ret.put("receiving", portalTransferServer != null || portalWebServer != null);
        ret.put("webMode", portalWebServer != null);
        ret.put("sending", portalTransferClient != null);
        ret.put("connected", isHost || isGuest);
        ret.put("isHost", isHost);
        ret.put("peerName", isHost ? (hostPeer != null ? hostPeer.getValue() : "Peer") : (isGuest ? guestPeerName : null));
        ret.put("connId", isHost ? (hostPeer != null ? hostPeer.getKey() : null) : null);
        ret.put("transferring", portalTransferServer != null && portalTransferServer.hasActiveTransfer());
        // The files staged for sharing, so a reopened screen shows them again instead of an empty list.
        JSArray staged = new JSArray();
        if (portalWebServer != null) {
            for (LinkPortalEntry entry : portalWebServer.stagedEntries()) {
                JSObject file = new JSObject();
                file.put("name", entry.name);
                file.put("localPath", entry.uri.toString());
                staged.put(file);
            }
        } else if (portalTransferServer != null) {
            for (LinkFileTransferServer.SharedFileEntry entry : portalTransferServer.stagedFiles()) {
                JSObject file = new JSObject();
                file.put("name", entry.name);
                file.put("localPath", entry.uri.toString());
                staged.put(file);
            }
        }
        ret.put("stagedFiles", staged);
        if (portalWebServer != null) {
            // The Web Portal: its port may not be the usual one, and a browser may already be connected.
            ret.put("port", portalWebServer.port());
            String guest = portalWebServer.admittedGuest();
            if (guest != null) {
                ret.put("connected", true);
                ret.put("isHost", true);
                ret.put("peerName", "Browser");
                ret.put("connId", guest);
            }
        } else if (portalTransferServer != null) {
            ret.put("port", LinkTransport.PORTAL_TRANSFER_PORT);
        }
        call.resolve(ret);
    }
}
