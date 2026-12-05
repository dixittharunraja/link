package in.rodix.link;

import in.rodix.link.util.LinkErrorCode;

import app.tauri.plugin.JSObject;

// Downloads, uploads and document copies to and from a paired device's file server, split from
// LinkRemoteFiles (which keeps the bridge methods and the connections) because the pipelining and
// cancellation here are the involved part. Chunks are pipelined (FS_CHUNKS_IN_FLIGHT per file) and a
// folder moves FS_FILES_IN_FLIGHT files at once after a single listing walk, so neither a large file
// nor a tree of small ones is paced by one round trip at a time.
final class LinkRemoteTransfers {
    private static final int FS_CHUNKS_IN_FLIGHT = 4;
    // Files of one folder transfer moved at once, as desktop's core/fs_transfer.rs does.
    private static final int FS_FILES_IN_FLIGHT = 4;

    private final LinkRemoteFiles files;
    private final java.util.concurrent.ExecutorService fsPool;
    private final java.util.Set<String> cancelledTransfers = java.util.Collections.synchronizedSet(new java.util.HashSet<>());

    LinkRemoteTransfers(LinkRemoteFiles files, java.util.concurrent.ExecutorService fsPool) {
        this.files = files;
        this.fsPool = fsPool;
    }

    void cancel(String transferId) {
        cancelledTransfers.add(transferId);
    }

    /** Progress shared by the files of one transfer, which may be in flight together. */
    private final class FsProgress {
        final String transferId;
        final String direction;
        final String deviceId;
        final String path;
        volatile long total;
        private final java.util.concurrent.atomic.AtomicLong transferred = new java.util.concurrent.atomic.AtomicLong();
        private long lastEmitAt;

        FsProgress(String transferId, String direction, String deviceId, String path) {
            this.transferId = transferId;
            this.direction = direction;
            this.deviceId = deviceId;
            this.path = path;
        }

        void check() throws Exception {
            if (cancelledTransfers.contains(transferId)) throw new Exception("Transfer cancelled");
        }

        void advance(long bytes) {
            transferred.addAndGet(bytes);
            emit(false);
        }

        synchronized void emit(boolean force) {
            long now = System.currentTimeMillis();
            if (!force && now - lastEmitAt < 100) return;
            lastEmitAt = now;
            emitFsTransferProgress(transferId, direction, deviceId, path, transferred.get(), total);
        }
    }

    private interface FsJob<T> {
        void run(T item) throws Exception;
    }

    /** Runs `job` over `items`, FS_FILES_IN_FLIGHT at a time. The first failure cancels the rest and is thrown. */
    private <T> void runFsJobs(java.util.List<T> items, FsJob<T> job) throws Exception {
        java.util.concurrent.ExecutorCompletionService<Void> done = new java.util.concurrent.ExecutorCompletionService<>(fsPool);
        java.util.List<java.util.concurrent.Future<Void>> started = new java.util.ArrayList<>();
        java.util.Iterator<T> next = items.iterator();
        int running = 0;
        try {
            while (next.hasNext() || running > 0) {
                while (running < FS_FILES_IN_FLIGHT && next.hasNext()) {
                    T item = next.next();
                    started.add(done.submit(() -> {
                        job.run(item);
                        return null;
                    }));
                    running++;
                }
                java.util.concurrent.Future<Void> finished = done.take();
                running--;
                awaitChunk(finished);
            }
        } finally {
            for (java.util.concurrent.Future<Void> future : started) future.cancel(true);
        }
    }

    /** The result of a pool task, with the task's own exception rethrown rather than wrapped. */
    private static <T> T awaitChunk(java.util.concurrent.Future<T> future) throws Exception {
        try {
            return future.get();
        } catch (java.util.concurrent.ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof Exception) throw (Exception) cause;
            throw e;
        }
    }

    private void emitFsTransferProgress(String transferId, String direction, String deviceId, String path, long transferred, long total) {
        JSObject data = new JSObject();
        data.put("transferId", transferId);
        data.put("direction", direction);
        data.put("deviceId", deviceId);
        data.put("path", path);
        data.put("transferred", transferred);
        data.put("total", total);
        files.notifyListeners("fsTransferProgress", data);
    }

    /** One file or folder of a remote tree, found by the single listing walk of a folder download. */
    private static final class RemoteItem {
        final String remote;
        final java.io.File local;
        final boolean isDir;
        final long size;

        RemoteItem(String remote, java.io.File local, boolean isDir, long size) {
            this.remote = remote;
            this.local = local;
            this.isDir = isDir;
            this.size = size;
        }
    }

    void downloadFsFile(LinkCall call, String deviceId, String remotePath, String transferId) {
        try {
            org.json.JSONObject stat = files.withFs(deviceId, client -> client.request("stat", LinkRemoteFiles.fsArgs(remotePath)));
            String name = LinkRemotePaths.baseName(remotePath);
            if (name.isEmpty()) name = "download";
            java.io.File dir = LinkShare.saveDir();
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            FsProgress progress = new FsProgress(transferId, "download", deviceId, remotePath);

            if (stat.optBoolean("isDirectory", false)) {
                java.io.File destDir = LinkRemotePaths.uniqueDestFile(dir, name);
                java.util.List<RemoteItem> items = new java.util.ArrayList<>();
                walkRemote(deviceId, remotePath, destDir, items, progress);
                java.util.List<RemoteItem> fileItems = new java.util.ArrayList<>();
                long total = 0;
                //noinspection ResultOfMethodCallIgnored
                destDir.mkdirs();
                for (RemoteItem item : items) {
                    if (item.isDir) {
                        //noinspection ResultOfMethodCallIgnored
                        item.local.mkdirs();
                    } else {
                        fileItems.add(item);
                        total += item.size;
                    }
                }
                progress.total = total;
                runFsJobs(fileItems, item -> downloadRemoteFile(deviceId, item.remote, item.local, item.size, progress));
            } else {
                long size = stat.optLong("size", 0);
                progress.total = size;
                downloadRemoteFile(deviceId, remotePath, LinkRemotePaths.uniqueDestFile(dir, name), size, progress);
            }
            progress.emit(true);
            call.resolve();
        } catch (Exception e) {
            call.reject("Download failed: " + e.getMessage());
        } finally {
            cancelledTransfers.remove(transferId);
        }
    }

    /** Every file and folder under a remote folder, parents before their children. */
    private void walkRemote(String deviceId, String remotePath, java.io.File localDir, java.util.List<RemoteItem> out, FsProgress progress) throws Exception {
        progress.check();
        org.json.JSONObject listing = files.withFs(deviceId, client -> client.request("readdir", LinkRemoteFiles.fsArgs(remotePath)));
        org.json.JSONArray entries = listing.optJSONArray("files");
        if (entries == null) return;
        for (int i = 0; i < entries.length(); i++) {
            org.json.JSONObject item = entries.getJSONObject(i);
            String childName = item.optString("name", "");
            if (childName.isEmpty()) continue;
            String childRemote = LinkRemotePaths.join(remotePath, childName);
            java.io.File childLocal = new java.io.File(localDir, childName);
            if (item.optBoolean("isDirectory", false)) {
                out.add(new RemoteItem(childRemote, childLocal, true, 0));
                walkRemote(deviceId, childRemote, childLocal, out, progress);
            } else {
                out.add(new RemoteItem(childRemote, childLocal, false, item.optLong("size", 0)));
            }
        }
    }

    private void downloadRemoteFile(String deviceId, String remotePath, java.io.File destFile, long size, FsProgress progress) throws Exception {
        java.io.File parent = destFile.getParentFile();
        if (parent != null && !parent.exists()) {
            //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        }
        final int chunkSize = LinkRemoteFiles.FS_CHUNK_SIZE;
        // Several chunks are requested ahead and written in order as they arrive.
        java.util.ArrayDeque<java.util.concurrent.Future<byte[]>> inFlight = new java.util.ArrayDeque<>();
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(destFile, "rw")) {
            long requested = 0;
            long offset = 0;
            while (offset < size) {
                progress.check();
                while (inFlight.size() < FS_CHUNKS_IN_FLIGHT && requested < size) {
                    org.json.JSONObject args = LinkRemoteFiles.fsArgs(remotePath);
                    args.put("offset", requested);
                    args.put("length", (int) Math.min(chunkSize, size - requested));
                    inFlight.add(fsPool.submit(() -> files.withFs(deviceId, client -> client.requestData("read", args))));
                    requested += Math.min(chunkSize, size - requested);
                }
                int expected = (int) Math.min(chunkSize, size - offset);
                byte[] chunk = awaitChunk(inFlight.poll());
                if (chunk.length == 0) break;
                raf.write(chunk);
                offset += chunk.length;
                progress.advance(chunk.length);
                // A short chunk means the file shrank while it was copied: what follows is gone.
                if (chunk.length < expected) break;
            }
        } finally {
            for (java.util.concurrent.Future<byte[]> pending : inFlight) pending.cancel(true);
        }
    }

    private static final String[] FS_DOC_PROJECTION = {
        android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        android.provider.DocumentsContract.Document.COLUMN_MIME_TYPE,
        android.provider.DocumentsContract.Document.COLUMN_SIZE,
    };

    /** One file or folder of a picked tree, found by the single listing walk of a folder upload. */
    private static final class LocalItem {
        final android.net.Uri uri;
        final String remote;
        final boolean isDir;
        final long size;

        LocalItem(android.net.Uri uri, String remote, boolean isDir, long size) {
            this.uri = uri;
            this.remote = remote;
            this.isDir = isDir;
            this.size = size;
        }
    }

    void uploadFsItem(LinkCall call, String deviceId, android.net.Uri uri, String remoteParentPath, String transferId) {
        try {
            if (android.provider.DocumentsContract.isTreeUri(uri)) {
                String rootDocId = android.provider.DocumentsContract.getTreeDocumentId(uri);
                String treeName = queryDocumentDisplayName(uri, rootDocId);
                if (treeName == null || treeName.isEmpty()) treeName = "Folder";
                String remoteRootPath = LinkRemotePaths.join(remoteParentPath, treeName);
                FsProgress progress = new FsProgress(transferId, "upload", deviceId, remoteRootPath);
                java.util.List<LocalItem> items = new java.util.ArrayList<>();
                items.add(new LocalItem(uri, remoteRootPath, true, 0));
                walkTree(uri, rootDocId, remoteRootPath, items, progress);
                java.util.List<LocalItem> fileItems = new java.util.ArrayList<>();
                long total = 0;
                // Folders first, in walk order (parents before children), then the files several at a time.
                for (LocalItem item : items) {
                    if (item.isDir) {
                        progress.check();
                        org.json.JSONObject args = LinkRemoteFiles.fsArgs(item.remote);
                        args.put("isDirectory", true);
                        files.withFs(deviceId, client -> client.request("create", args));
                    } else {
                        fileItems.add(item);
                        total += item.size;
                    }
                }
                progress.total = total;
                runFsJobs(fileItems, item -> uploadFileBytes(deviceId, item.uri, item.remote, progress));
                progress.emit(true);
            } else {
                String name = "file";
                long size = 0;
                try (android.database.Cursor cursor = files.getContext().getContentResolver().query(uri, null, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                        int sizeIdx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE);
                        if (nameIdx >= 0) name = cursor.getString(nameIdx);
                        if (sizeIdx >= 0) size = cursor.getLong(sizeIdx);
                    }
                } catch (Exception noMetadata) {
                    // A provider without name/size columns: upload as "file" with an unknown total.
                }
                String remotePath = LinkRemotePaths.join(remoteParentPath, name);
                FsProgress progress = new FsProgress(transferId, "upload", deviceId, remotePath);
                progress.total = size;
                uploadFileBytes(deviceId, uri, remotePath, progress);
                progress.emit(true);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Upload failed: " + e.getMessage());
        } finally {
            cancelledTransfers.remove(transferId);
        }
    }

    private String queryDocumentDisplayName(android.net.Uri treeUri, String documentId) {
        android.net.Uri docUri = android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, documentId);
        try (android.database.Cursor cursor = files.getContext().getContentResolver().query(
                docUri, new String[]{android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) return cursor.getString(0);
        } catch (Exception noName) {
            // The caller falls back to a generic folder name.
        }
        return null;
    }

    /** Every file and folder under a picked tree, parents before their children. */
    private void walkTree(android.net.Uri treeUri, String documentId, String remoteParentPath, java.util.List<LocalItem> out, FsProgress progress) throws Exception {
        progress.check();
        android.net.Uri childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, documentId);
        java.util.List<String[]> folders = new java.util.ArrayList<>();
        try (android.database.Cursor cursor = files.getContext().getContentResolver().query(childrenUri, FS_DOC_PROJECTION, null, null, null)) {
            if (cursor == null) return;
            while (cursor.moveToNext()) {
                String childId = cursor.getString(0);
                String name = cursor.getString(1);
                if (name == null || name.isEmpty()) name = "item";
                String remotePath = LinkRemotePaths.join(remoteParentPath, name);
                if (android.provider.DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(2))) {
                    folders.add(new String[]{childId, remotePath});
                } else {
                    out.add(new LocalItem(android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, childId), remotePath, false, cursor.getLong(3)));
                }
            }
        }
        // Recursing after the cursor is closed keeps one cursor open at a time however deep the tree.
        for (String[] folder : folders) {
            out.add(new LocalItem(null, folder[1], true, 0));
            walkTree(treeUri, folder[0], folder[1], out, progress);
        }
    }

    private void uploadFileBytes(String deviceId, android.net.Uri fileUri, String remotePath, FsProgress progress) throws Exception {
        progress.check();
        org.json.JSONObject createArgs = LinkRemoteFiles.fsArgs(remotePath);
        createArgs.put("isDirectory", false);
        files.withFs(deviceId, client -> client.request("create", createArgs));

        // A bounded producer: each chunk is read as the previous ones are still being written, with
        // at most FS_CHUNKS_IN_FLIGHT chunks (and their buffers) outstanding.
        java.util.ArrayDeque<java.util.concurrent.Future<Integer>> inFlight = new java.util.ArrayDeque<>();
        try (java.io.InputStream in = files.getContext().getContentResolver().openInputStream(fileUri)) {
            if (in == null) throw new Exception("Failed to open file for reading");
            long offset = 0;
            boolean eof = false;
            while (!eof || !inFlight.isEmpty()) {
                progress.check();
                while (!eof && inFlight.size() < FS_CHUNKS_IN_FLIGHT) {
                    byte[] chunk = new byte[LinkRemoteFiles.FS_CHUNK_SIZE];
                    int filled = 0;
                    int n;
                    while (filled < chunk.length && (n = in.read(chunk, filled, chunk.length - filled)) != -1) filled += n;
                    if (filled < chunk.length) eof = true;
                    if (filled == 0) break;
                    final long chunkOffset = offset;
                    final int length = filled;
                    inFlight.add(fsPool.submit(() -> {
                        files.withFs(deviceId, client -> {
                            client.write(remotePath, chunkOffset, chunk, length);
                            return null;
                        });
                        return length;
                    }));
                    offset += filled;
                }
                if (inFlight.isEmpty()) break;
                progress.advance(awaitChunk(inFlight.poll()));
            }
        } finally {
            for (java.util.concurrent.Future<Integer> pending : inFlight) pending.cancel(true);
        }
    }

    /** See LinkRemoteFiles.fsOpenDocument for why documents are copied rather than streamed. */
    void openFsDocument(LinkCall call, String deviceId, String remotePath, String transferId) {
        try {
            org.json.JSONObject statInfo = files.withFs(deviceId, client -> client.request("stat", LinkRemoteFiles.fsArgs(remotePath)));
            if (statInfo.optBoolean("isDirectory", false)) {
                call.reject("Cannot open a directory");
                return;
            }
            long size = statInfo.optLong("size", 0);

            String name = LinkRemotePaths.baseName(remotePath);
            if (name.isEmpty()) name = "document";
            // Fresh subdirectory per open: same-named documents would otherwise collide, and the
            // read-only bit would block overwriting an old copy.
            java.io.File dir = new java.io.File(files.getContext().getCacheDir(),
                "documents/" + System.currentTimeMillis());
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            java.io.File destFile = new java.io.File(dir, name);

            FsProgress progress = new FsProgress(transferId, "download", deviceId, remotePath);
            progress.total = size;
            downloadRemoteFile(deviceId, remotePath, destFile, size, progress);
            progress.emit(true);

            //noinspection ResultOfMethodCallIgnored
            destFile.setReadOnly();

            android.net.Uri contentUri = androidx.core.content.FileProvider.getUriForFile(
                files.getContext(), files.getContext().getPackageName() + ".fileprovider", destFile);
            android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_VIEW);
            intent.setDataAndType(contentUri, LinkFsStreamServer.mimeFor(name));
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK
                | android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            files.getContext().startActivity(intent);
            call.resolve();
        } catch (android.content.ActivityNotFoundException e) {
            call.reject(LinkErrorCode.UNSUPPORTED, "No app installed that can open this file type");
        } catch (Exception e) {
            call.reject("Could not open document: " + e.getMessage());
        } finally {
            cancelledTransfers.remove(transferId);
        }
    }
}
