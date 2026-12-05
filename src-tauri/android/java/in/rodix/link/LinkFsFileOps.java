package in.rodix.link;

import in.rodix.link.security.LinkFsPaths;

import android.os.Environment;
import android.util.Log;

import org.java_websocket.WebSocket;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.nio.ByteBuffer;
import java.util.List;

// The file server's file actions (listRoots, readdir, stat, read, write, create, delete, rename),
// split from LinkFsServer so the server class is only connection handling and routing. Every
// path-taking action checks the storage roots here, on the exposed device, before touching disk.
final class LinkFsFileOps {
    private static final String TAG = "LinkFsServer";
    private static final String DENIED = "Access Denied (outside allowed roots)";

    private final List<String> allowedRoots;
    private final LinkFsChannels channels;

    LinkFsFileOps(List<String> allowedRoots, LinkFsChannels channels) {
        this.allowedRoots = allowedRoots;
        this.channels = channels;
    }

    boolean isPathAllowed(String path) {
        return LinkFsPaths.isPathAllowed(path, allowedRoots);
    }

    /** The checked canonical File every action works on, or null when the path is outside the roots. */
    File resolve(String path) {
        return LinkFsPaths.resolveAllowed(path, allowedRoots);
    }

    void handleListRoots(WebSocket conn, String id) {
        try {
            JSONArray roots = new JSONArray();

            File primary = Environment.getExternalStorageDirectory();
            JSONObject primaryObj = new JSONObject();
            primaryObj.put("name", "Internal Storage");
            primaryObj.put("path", primary.getAbsolutePath());
            primaryObj.put("totalSpace", primary.getTotalSpace());
            primaryObj.put("freeSpace", primary.getUsableSpace());
            roots.put(primaryObj);

            // Secondary volumes (SD cards, USB) appear under /storage.
            File storageDir = new File("/storage");
            if (storageDir.exists() && storageDir.isDirectory()) {
                File[] files = storageDir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (f.isDirectory() && f.canRead() && LinkFsPaths.isSecondaryVolumeName(f.getName())) {
                            JSONObject root = new JSONObject();
                            root.put("name", f.getName());
                            root.put("path", f.getAbsolutePath());
                            root.put("totalSpace", f.getTotalSpace());
                            root.put("freeSpace", f.getUsableSpace());
                            roots.put(root);
                        }
                    }
                }
            }

            JSONObject resp = new JSONObject();
            resp.put("id", id);
            resp.put("success", true);
            resp.put("roots", roots);
            conn.send(resp.toString());
        } catch (Exception e) {
            Log.e(TAG, "handleListRoots failed for id=" + id, e);
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    /**
     * One page of a folder: names sorted, so pages line up across requests, and only the page's
     * entries are stat'ed (three system calls each, the slow part of a camera folder with thousands
     * of photos). `limit` 0 means the rest of the folder. Reply: { files, hasMore }.
     */
    void handleReaddir(WebSocket conn, String id, String path, int offset, int limit) {
        File dir = resolve(path);
        if (dir == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            String[] names = dir.list();
            if (names == null) {
                LinkFsReplies.sendError(conn, id, "Directory not found");
                return;
            }
            java.util.Arrays.sort(names);
            int[] window = LinkFsFrames.pageWindow(names.length, offset, limit);
            int start = window[0];
            int end = window[1];

            JSONArray files = new JSONArray();
            for (int i = start; i < end; i++) {
                File f = new File(dir, names[i]);
                boolean isDirectory = f.isDirectory();
                JSONObject fileObj = new JSONObject();
                fileObj.put("name", names[i]);
                fileObj.put("isDirectory", isDirectory);
                fileObj.put("size", isDirectory ? 0 : f.length());
                fileObj.put("mtime", f.lastModified());
                files.put(fileObj);
            }

            JSONObject resp = new JSONObject();
            resp.put("id", id);
            resp.put("success", true);
            resp.put("files", files);
            resp.put("hasMore", end < names.length);
            conn.send(resp.toString());
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    void handleStat(WebSocket conn, String id, String path) {
        File f = resolve(path);
        if (f == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            if (!f.exists()) {
                LinkFsReplies.sendError(conn, id, "File not found");
                return;
            }

            JSONObject resp = new JSONObject();
            resp.put("id", id);
            resp.put("success", true);
            resp.put("name", new File(path).getName()); // the name asked for, even through a symlink
            resp.put("isDirectory", f.isDirectory());
            resp.put("size", f.isDirectory() ? 0 : f.length());
            resp.put("mtime", f.lastModified());
            conn.send(resp.toString());
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    void handleRead(WebSocket conn, String id, String path, long offset, int length) {
        File f = resolve(path);
        if (f == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            if (!f.exists() || f.isDirectory()) {
                LinkFsReplies.sendError(conn, id, "File not found");
                return;
            }

            long fileLen = f.length();
            if (offset >= fileLen) {
                LinkFsReplies.sendBinaryData(conn, id, new byte[0]);
                return;
            }

            int toRead = LinkFsFrames.readLength(fileLen, offset, length);
            // The bytes are read straight into the outgoing frame, after its header, instead of
            // into a separate array that would then be copied in.
            byte[] headerBytes = LinkFsReplies.binaryHeader(id);
            ByteBuffer frame = ByteBuffer.allocate(4 + headerBytes.length + toRead);
            frame.putInt(headerBytes.length);
            frame.put(headerBytes);
            channels.readInto(f.getPath(), frame, offset, 4 + headerBytes.length);
            frame.flip();
            conn.send(frame);
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    void handleWrite(WebSocket conn, String id, String path, long offset, ByteBuffer data) {
        File f = resolve(path);
        if (f == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            File parent = f.getParentFile();
            if (parent != null && !parent.exists()) {
                parent.mkdirs();
            }
            channels.writeAt(f.getPath(), data, offset);
            LinkFsReplies.sendResult(conn, id, true);
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    void handleCreate(WebSocket conn, String id, String path, boolean isDirectory) {
        File f = resolve(path);
        if (f == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            boolean created;
            if (isDirectory) {
                created = f.mkdirs();
            } else {
                File parent = f.getParentFile();
                if (parent != null && !parent.exists()) {
                    parent.mkdirs();
                }
                created = f.createNewFile();
            }
            LinkFsReplies.sendResult(conn, id, created || f.exists());
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    void handleDelete(WebSocket conn, String id, String path) {
        File f = resolve(path);
        if (f == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            channels.closeReadChannel(f.getPath());
            boolean deleted = deleteRecursive(f);
            LinkFsReplies.sendResult(conn, id, deleted);
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }

    private static boolean deleteRecursive(File file) {
        if (file.isDirectory()) {
            File[] list = file.listFiles();
            if (list != null) {
                for (File f : list) {
                    deleteRecursive(f);
                }
            }
        }
        return file.delete();
    }

    void handleRename(WebSocket conn, String id, String path, String newPath) {
        File src = resolve(path);
        File dest = resolve(newPath);
        if (src == null || dest == null) {
            LinkFsReplies.sendError(conn, id, DENIED);
            return;
        }
        try {
            File parent = dest.getParentFile();
            if (parent != null && !parent.exists()) {
                parent.mkdirs();
            }

            channels.closeReadChannel(src.getPath());
            channels.closeReadChannel(dest.getPath());
            boolean renamed = src.renameTo(dest);
            LinkFsReplies.sendResult(conn, id, renamed);
        } catch (Exception e) {
            LinkFsReplies.sendError(conn, id, e.getMessage());
        }
    }
}
