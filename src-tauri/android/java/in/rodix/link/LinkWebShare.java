package in.rodix.link;
import in.rodix.link.util.LinkQuiet;
import in.rodix.link.security.LinkPolicy;

import in.rodix.link.util.LinkExecutors;
import in.rodix.link.security.LinkPortalLimits;

// Browser access to this phone, the same Web Portal the desktop offers (core/portal.rs): a small web page served over
// plain HTTP on the local network, so any device with a browser, Link installed or not, can exchange files with it.
// The browser asks to join and shows a short PIN; the same PIN appears in the app (the File Transfer tool's guest
// prompt) and the phone's owner accepts or rejects. An admitted browser can download the files staged in the app and
// upload files into the phone's Link/Downloads folder. Downloads stream straight from the content:// URIs they were picked as, so
// nothing is copied.

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;

public final class LinkWebShare {
    private static final String TAG = "LinkWebShare";
    private static final long PENDING_MS = 120_000; // how long a browser may wait to be accepted
    private static final int MAX_PENDING = 10;
    private static final long GONE_MS = 15_000; // an admitted browser silent this long has left

    /** Events for the app's File Transfer screen (approve mode). */
    public interface Listener {
        /** A browser asked to join. `pin` is shown on both screens; call acceptGuest or rejectGuest. */
        void onGuestPending(String connId, String pin, String remoteAddress);

        void onGuestAdmitted(String connId);

        /** An admitted browser left (closed the page, went quiet, or was disconnected), or a join request timed out. */
        void onGuestClosed(String connId);

        void onUploadStarted(String connId, String name, long size);

        void onUploadComplete(String connId, String path);

        void onError(String message);

        /** The portal stopped by itself after LinkPortalLimits.IDLE_STOP_MS without a guest. */
        void onIdleStopped();
    }

    private static final class Pending {
        final String ip;
        final String pin;
        final long createdAt = System.currentTimeMillis();
        volatile String state = "pending"; // pending | admitted | rejected | closed
        volatile String token;
        // Every request from the admitted browser refreshes this; a browser that goes quiet is considered gone.
        volatile long lastSeen = System.currentTimeMillis();
        // Transfers in progress, so a long upload or download is not mistaken for a browser that went quiet.
        final java.util.concurrent.atomic.AtomicInteger busy = new java.util.concurrent.atomic.AtomicInteger();

        Pending(String ip, String pin) {
            this.ip = ip;
            this.pin = pin;
        }
    }

    private final Context app;
    private volatile List<LinkPortalEntry> entries;
    private final Listener listener;
    private final File uploadDir;
    private final ServerSocket server;
    private final ExecutorService pool = LinkExecutors.newServerPool("link-webshare", 8);
    // The last moment a browser was waiting or admitted (or the portal started); see LinkPortalLimits.
    private volatile long lastGuestAt = android.os.SystemClock.elapsedRealtime();
    private java.util.concurrent.ScheduledFuture<?> watchdog;
    private final Map<String, String> tokens = new HashMap<>(); // token -> connId ("" in PIN mode)
    private final Map<String, Pending> pending = new HashMap<>();
    private final SecureRandom random = new SecureRandom();
    // What the phone last saw, shown on the share screen so a browser that cannot connect can be told from one that
    // never reaches this phone at all.
    private volatile String lastEvent = "No visit yet";
    private volatile boolean stopped = false;
    private volatile int downloads = 0;

    // The portal speaks only HTTPS (LinkDeviceManager.portalTls), so nothing a browser and this phone exchange can be
    // read by others on the Wi-Fi. Unlike the desktop it does not redirect plain HTTP: Android cannot hand a byte
    // already read to TLS, and the address and QR code it shows are https:// anyway.
    private LinkWebShare(Context app, List<LinkPortalEntry> entries, Listener listener, File uploadDir, int port, javax.net.ssl.SSLContext tls) throws IOException {
        this.app = app;
        this.entries = entries;
        this.listener = listener;
        this.uploadDir = uploadDir;
        javax.net.ssl.SSLServerSocket socket = (javax.net.ssl.SSLServerSocket) tls.getServerSocketFactory().createServerSocket();
        LinkPinning.configureServer(socket);
        // After configureServer, which asks for a client certificate: a browser has none to present.
        socket.setWantClientAuth(false);
        socket.setReuseAddress(true);
        socket.bind(new InetSocketAddress(port));
        this.server = socket;
    }

    /** The File Transfer tab's Web Portal: browsers ask to join and the phone's owner accepts them. */
    public static LinkWebShare startPortal(Context context, int port, File uploadDir, Listener listener, javax.net.ssl.SSLContext tls) throws IOException {
        LinkWebShare share = new LinkWebShare(context.getApplicationContext(), Collections.<LinkPortalEntry>emptyList(), listener, uploadDir, port, tls);
        share.run();
        return share;
    }

    private void run() {
        LinkExecutors.startLoop("link-webshare-accept", this::acceptLoop);
        // The page asks for the file list every few seconds, which doubles as a heartbeat: a browser that has stopped
        // (tab closed, Wi-Fi lost) is dropped, and so is a join request nobody answered, so the app can show its QR
        // code again instead of waiting for a connection that is gone. It runs only while the portal does, and the
        // portal stops itself once nobody has used it for LinkPortalLimits.IDLE_STOP_MS.
        watchdog = LinkExecutors.timer().scheduleWithFixedDelay(this::watch, 3, 3, java.util.concurrent.TimeUnit.SECONDS);
    }

    private void watch() {
        if (stopped) return;
        long now = System.currentTimeMillis();
        java.util.List<String> idle = new java.util.ArrayList<>();
        java.util.List<String> expired = new java.util.ArrayList<>();
        boolean anyGuest = false;
        synchronized (pending) {
            java.util.Iterator<Map.Entry<String, Pending>> it = pending.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, Pending> entry = it.next();
                Pending p = entry.getValue();
                if ("pending".equals(p.state) && now - p.createdAt > PENDING_MS) {
                    p.state = "rejected";
                    expired.add(entry.getKey());
                } else if ("admitted".equals(p.state) && p.busy.get() == 0 && now - p.lastSeen > GONE_MS) {
                    idle.add(entry.getKey());
                } else if (("closed".equals(p.state) || "rejected".equals(p.state)) && now - p.lastSeen > 5 * 60_000) {
                    it.remove();
                }
                if ("pending".equals(p.state) || "admitted".equals(p.state)) anyGuest = true;
            }
        }
        for (String id : expired) listener.onGuestClosed(id);
        for (String id : idle) closeGuest(id);
        long clock = android.os.SystemClock.elapsedRealtime();
        if (anyGuest) lastGuestAt = clock;
        if (LinkPortalLimits.idleStop(clock, lastGuestAt, anyGuest)) {
            Log.i(TAG, "Portal unused for " + (LinkPortalLimits.IDLE_STOP_MS / 60_000) + " minutes; stopping it");
            stop();
            listener.onIdleStopped();
        }
    }

    public int port() {
        return server.getLocalPort();
    }

    public int downloadCount() {
        return downloads;
    }

    public String lastEvent() {
        return lastEvent;
    }

    public boolean isRunning() {
        return !stopped;
    }

    /** The files browsers may download right now, so a reopened screen can show them again. */
    public List<LinkPortalEntry> stagedEntries() {
        return entries;
    }

    /** Files browsers may download (approve mode: whatever the app staged). */
    public void setEntries(List<LinkPortalEntry> files) {
        this.entries = files;
    }

    /** The phone's owner accepted a browser that asked to join. */
    public void acceptGuest(String connId) {
        Pending p;
        synchronized (pending) {
            p = pending.get(connId);
            if (p == null || !"pending".equals(p.state)) return;
            p.token = newToken();
            p.state = "admitted";
        }
        synchronized (tokens) {
            tokens.put(p.token, connId);
        }
        lastEvent = p.ip + " was accepted";
        if (listener != null) listener.onGuestAdmitted(connId);
    }

    /** Ends an admitted browser's session: its token stops working and the app is told. */
    public void closeGuest(String connId) {
        Pending p;
        synchronized (pending) {
            p = pending.get(connId);
            if (p == null || "closed".equals(p.state) || "rejected".equals(p.state)) return;
            p.state = "closed";
            p.lastSeen = System.currentTimeMillis();
        }
        synchronized (tokens) {
            tokens.values().removeIf(connId::equals);
        }
        lastEvent = p.ip + " left";
        listener.onGuestClosed(connId);
    }

    /** The first admitted browser, if one is connected. */
    public String admittedGuest() {
        synchronized (pending) {
            for (Map.Entry<String, Pending> entry : pending.entrySet()) {
                if ("admitted".equals(entry.getValue().state)) return entry.getKey();
            }
        }
        return null;
    }

    public void rejectGuest(String connId) {
        synchronized (pending) {
            Pending p = pending.get(connId);
            if (p != null && "pending".equals(p.state)) p.state = "rejected";
        }
    }

    public String pendingAddress(String connId) {
        synchronized (pending) {
            Pending p = pending.get(connId);
            return p != null ? p.ip : null;
        }
    }

    /** The address a browser on the same network opens, or null when this phone has no local network address. */
    public String url() {
        String ip = LinkLocalAddresses.portalAddress();
        return ip == null ? null : "https://" + ip + ":" + port() + "/";
    }

    public synchronized void stop() {
        if (stopped) return;
        stopped = true;
        try {
            server.close();
        } catch (IOException ignored) {
            // The server socket is already closed, which is the state wanted.
        }
        pool.shutdownNow();
        if (watchdog != null) watchdog.cancel(false);
        synchronized (tokens) {
            tokens.clear();
        }
    }

    private String newToken() {
        byte[] raw = new byte[16];
        random.nextBytes(raw);
        StringBuilder token = new StringBuilder();
        for (byte value : raw) token.append(String.format(java.util.Locale.ROOT, "%02x", value));
        return token.toString();
    }

    private void acceptLoop() {
        while (!stopped) {
            Socket socket = null;
            try {
                socket = server.accept();
                // The server listens on every interface so the Wi-Fi and hotspot networks both work, but only
                // a device on a local network may use it: a mobile-data or VPN address is closed at once.
                if (!LinkPolicy.isLocalNetworkAddress(socket.getInetAddress())) {
                    socket.close();
                    continue;
                }
                socket.setSoTimeout(15_000);
                final Socket accepted = socket;
                pool.execute(() -> handle(accepted));
            } catch (Throwable e) {
                if (stopped) return;
                // One bad connection must not end the listener.
                Log.w(TAG, "accept failed", e);
                lastEvent = "Error while accepting: " + e;
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                        // The browser already closed its side; the socket is done either way.
                    }
                }
                if (server.isClosed()) return;
            }
        }
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();
            String head = LinkHttp.readHead(in);
            if (head == null) return;
            String[] lines = head.split("\r\n");
            String[] request = lines[0].split(" ");
            if (request.length < 2) return;
            String method = request[0];
            String target = request[1];
            String path = target;
            String query = "";
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q + 1);
            }
            String ip = s.getInetAddress().getHostAddress();

            if ("GET".equals(method) && ("/".equals(path) || "/index.html".equals(path))) {
                lastEvent = ip + " opened the page";
                LinkHttp.respond(out, 200, "text/html; charset=utf-8", LinkWebPage.PAGE.getBytes(StandardCharsets.UTF_8));
            } else if ("POST".equals(method) && "/join".equals(path)) {
                join(out, ip);
            } else if ("GET".equals(method) && "/status".equals(path)) {
                status(out, LinkHttp.queryParam(query, "c"), ip);
            } else if ("GET".equals(method) && "/files".equals(path)) {
                String token = LinkHttp.queryParam(query, "token");
                if (!validToken(token, ip)) {
                    LinkHttp.respond(out, 403, "text/plain", "Not admitted".getBytes(StandardCharsets.UTF_8));
                } else {
                    LinkHttp.respond(out, 200, "application/json", filesJson().toString().getBytes(StandardCharsets.UTF_8));
                }
            } else if ("GET".equals(method) && path.startsWith("/f/")) {
                download(out, path.substring(3), LinkHttp.queryParam(query, "token"), ip, LinkHttp.header(lines, "Range"));
            } else if ("POST".equals(method) && "/leave".equals(path)) {
                // Sent by the page as it closes, so the app learns at once instead of after the quiet period.
                String connId = connFor(LinkHttp.queryParam(query, "token"), ip);
                if (connId != null) closeGuest(connId);
                LinkHttp.respond(out, 200, "text/plain", "OK".getBytes(StandardCharsets.UTF_8));
            } else if ("POST".equals(method) && "/up".equals(path)) {
                upload(in, out, lines, ip, LinkHttp.queryParam(query, "token"), LinkHttp.queryParam(query, "name"));
            } else {
                LinkHttp.respond(out, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8));
            }
        } catch (Throwable e) {
            // A browser that goes away mid-download is normal; anything else is shown on the share screen.
            Log.w(TAG, "connection ended: " + e);
            if (e instanceof javax.net.ssl.SSLHandshakeException) {
                // Expected once per new browser: it refuses the certificate until the guest accepts it.
                lastEvent = "A browser has not accepted the secure connection yet";
            } else if (!(e instanceof java.net.SocketException) && !(e instanceof java.net.SocketTimeoutException)) {
                lastEvent = "Error: " + e;
            }
        }
    }

    /** The session a token belongs to, or null when it is not valid. Any use of a token counts as the browser being alive.
     *  The portal is plain HTTP, so anyone on the network who sees a request can read its token; tying the token to
     *  the address the owner accepted makes a copied token useless from any other machine. */
    private String connFor(String token, String ip) {
        if (token == null || token.isEmpty() || ip == null) return null;
        String connId;
        synchronized (tokens) {
            connId = tokens.get(token);
        }
        if (connId == null) return null;
        synchronized (pending) {
            Pending p = pending.get(connId);
            if (p == null || !"admitted".equals(p.state) || !ip.equals(p.ip)) return null;
            p.lastSeen = System.currentTimeMillis();
        }
        return connId;
    }

    private boolean validToken(String token, String ip) {
        return connFor(token, ip) != null;
    }

    private Pending sessionOf(String connId) {
        synchronized (pending) {
            return pending.get(connId);
        }
    }

    // ---- Joining: the browser asks, the phone's owner compares the PIN and accepts ----

    private void join(OutputStream out, String ip) throws Exception {
        String connId;
        String shownPin;
        synchronized (pending) {
            long now = System.currentTimeMillis();
            java.util.Iterator<Map.Entry<String, Pending>> it = pending.entrySet().iterator();
            int waiting = 0;
            int fromThisAddress = 0;
            while (it.hasNext()) {
                Map.Entry<String, Pending> e = it.next();
                Pending p = e.getValue();
                if ("pending".equals(p.state) && now - p.createdAt > PENDING_MS) p.state = "rejected";
                if ("pending".equals(p.state)) {
                    waiting++;
                    if (p.ip.equals(ip)) fromThisAddress++;
                }
            }
            if (waiting >= MAX_PENDING || fromThisAddress >= 3) {
                LinkHttp.respond(out, 429, "text/plain", "Too many requests".getBytes(StandardCharsets.UTF_8));
                return;
            }
            byte[] raw = new byte[4];
            random.nextBytes(raw);
            connId = String.format(java.util.Locale.ROOT, "web-%02x%02x%02x%02x", raw[0], raw[1], raw[2], raw[3]);
            shownPin = String.format(java.util.Locale.ROOT, "%08X", random.nextInt());
            pending.put(connId, new Pending(ip, shownPin));
        }
        lastEvent = ip + " asked to join";
        listener.onGuestPending(connId, shownPin, ip);
        LinkHttp.respond(out, 200, "application/json", new JSONObject().put("conn", connId).put("pin", shownPin).toString().getBytes(StandardCharsets.UTF_8));
    }

    private void status(OutputStream out, String connId, String ip) throws Exception {
        Pending p;
        synchronized (pending) {
            p = pending.get(connId);
        }
        if (p == null || !p.ip.equals(ip)) {
            LinkHttp.respond(out, 404, "text/plain", "Unknown request".getBytes(StandardCharsets.UTF_8));
            return;
        }
        if ("pending".equals(p.state) && System.currentTimeMillis() - p.createdAt > PENDING_MS) p.state = "rejected";
        JSONObject result = new JSONObject().put("state", p.state);
        if ("admitted".equals(p.state)) result.put("token", p.token).put("files", filesJson());
        LinkHttp.respond(out, 200, "application/json", result.toString().getBytes(StandardCharsets.UTF_8));
    }

    private JSONArray filesJson() {
        JSONArray files = new JSONArray();
        try {
            for (LinkPortalEntry entry : entries) {
                files.put(new JSONObject().put("id", entry.id).put("name", entry.name).put("size", entry.size));
            }
        } catch (Exception ignored) {
            // A listing that cannot be built is sent empty; the page shows no files.
        }
        return files;
    }

    // ---- Browser -> phone: the file arrives as the raw request body and is saved into Link/Downloads ----

    private void upload(InputStream in, OutputStream out, String[] headerLines, String ip, String token, String rawName) throws Exception {
        String connId = connFor(token, ip);
        Pending session = connId != null ? sessionOf(connId) : null;
        if (session != null) session.busy.incrementAndGet();
        try {
            uploadNow(in, out, headerLines, ip, connId, rawName);
        } finally {
            if (session != null) {
                session.busy.decrementAndGet();
                session.lastSeen = System.currentTimeMillis();
            }
        }
    }

    private void uploadNow(InputStream in, OutputStream out, String[] headerLines, String ip, String connId, String rawName) throws Exception {
        if (connId == null) {
            LinkHttp.respond(out, 403, "text/plain", "Not admitted".getBytes(StandardCharsets.UTF_8));
            return;
        }
        long length = LinkHttp.headerLong(headerLines, "content-length");
        if (length < 0) {
            LinkHttp.respond(out, 411, "text/plain", "Length required".getBytes(StandardCharsets.UTF_8));
            return;
        }
        String name = LinkHttp.safeName(rawName);
        File dir = uploadDir;
        if (dir == null || (!dir.isDirectory() && !dir.mkdirs())) {
            LinkHttp.respond(out, 500, "text/plain", "Cannot save here".getBytes(StandardCharsets.UTF_8));
            return;
        }
        // Refused before a byte is written: too large, or it would nearly fill the phone.
        int refusal = LinkPortalLimits.uploadRefusal(length, freeBytes(dir));
        if (refusal != 0) {
            LinkHttp.respond(out, refusal, "text/plain", (refusal == 413 ? "File too large" : "Not enough space on the phone").getBytes(StandardCharsets.UTF_8));
            return;
        }
        File target = LinkHttp.uniqueFile(dir, name);
        File part = new File(dir, target.getName() + ".part");
        lastEvent = ip + " is sending " + name;
        listener.onUploadStarted(connId, name, length);
        boolean complete = false;
        try (FileOutputStream file = new FileOutputStream(part)) {
            byte[] chunk = new byte[131072];
            long left = length;
            while (left > 0) {
                int n = in.read(chunk, 0, (int) Math.min(chunk.length, left));
                if (n < 0) throw new IOException("The browser closed the connection early");
                file.write(chunk, 0, n);
                left -= n;
            }
            complete = true;
        } finally {
            if (!complete) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
            }
        }
        if (!part.renameTo(target)) throw new IOException("Could not save " + name);
        lastEvent = name + " received";
        listener.onUploadComplete(connId, target.getAbsolutePath());
        LinkHttp.respond(out, 200, "text/plain", "OK".getBytes(StandardCharsets.UTF_8));
    }

    /** Bytes that can be written under dir, counting cache the system would clear for it; -1 if unknown. */
    private long freeBytes(File dir) {
        try {
            android.os.storage.StorageManager sm = (android.os.storage.StorageManager) app.getSystemService(Context.STORAGE_SERVICE);
            if (sm != null) return sm.getAllocatableBytes(sm.getUuidForPath(dir));
        } catch (Exception ignored) {
            // Not a volume the storage manager knows: fall back to the file system's own figure.
        }
        @android.annotation.SuppressLint("UsableSpace") long usable = dir.getUsableSpace();
        return usable;
    }

    // ---- Phone -> browser ----

    private void download(OutputStream out, String id, String token, String ip, String range) throws Exception {
        String connId = connFor(token, ip);
        Pending session = connId != null ? sessionOf(connId) : null;
        if (session != null) session.busy.incrementAndGet();
        try {
            downloadNow(out, id, connId, range);
        } finally {
            if (session != null) {
                session.busy.decrementAndGet();
                session.lastSeen = System.currentTimeMillis();
            }
        }
    }

    private void downloadNow(OutputStream out, String id, String connId, String rangeHeader) throws Exception {
        if (connId == null) {
            LinkHttp.respond(out, 403, "text/plain", "Not admitted".getBytes(StandardCharsets.UTF_8));
            return;
        }
        LinkPortalEntry entry = null;
        for (LinkPortalEntry candidate : entries) {
            if (candidate.id.equals(id)) entry = candidate;
        }
        if (entry == null) {
            LinkHttp.respond(out, 404, "text/plain", "File not found".getBytes(StandardCharsets.UTF_8));
            return;
        }
        ContentResolver resolver = app.getContentResolver();
        InputStream source;
        try {
            source = resolver.openInputStream(entry.uri);
        } catch (Exception e) {
            source = null;
        }
        if (source == null) {
            LinkHttp.respond(out, 410, "text/plain", "The file is no longer available on the sender's phone".getBytes(StandardCharsets.UTF_8));
            return;
        }
        // A browser resuming an interrupted download asks for the rest with a Range header.
        long[] range = LinkHttp.parseRange(rangeHeader, entry.size);
        try (InputStream in = new BufferedInputStream(source, 131072)) {
            long remaining = -1;
            StringBuilder head;
            if (range != null) {
                long toSkip = range[0];
                while (toSkip > 0) {
                    long skipped = in.skip(toSkip);
                    if (skipped <= 0) {
                        if (in.read() < 0) break;
                        skipped = 1;
                    }
                    toSkip -= skipped;
                }
                remaining = range[1] - range[0] + 1;
                head = new StringBuilder("HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\n");
                head.append("Content-Range: bytes ").append(range[0]).append('-').append(range[1]).append('/').append(entry.size).append("\r\n");
                head.append("Content-Length: ").append(remaining).append("\r\n");
            } else {
                head = new StringBuilder("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n");
                if (entry.size >= 0) head.append("Content-Length: ").append(entry.size).append("\r\n");
            }
            if (entry.size >= 0) head.append("Accept-Ranges: bytes\r\n");
            head.append("Content-Disposition: attachment; filename*=UTF-8''")
                    .append(URLEncoder.encode(entry.name, "UTF-8").replace("+", "%20"))
                    .append("\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            lastEvent = "Sending " + entry.name;
            byte[] chunk = new byte[131072];
            int n;
            if (remaining < 0) {
                while ((n = in.read(chunk)) != -1) out.write(chunk, 0, n);
            } else {
                while (remaining > 0 && (n = in.read(chunk, 0, (int) Math.min(chunk.length, remaining))) != -1) {
                    out.write(chunk, 0, n);
                    remaining -= n;
                }
            }
            out.flush();
            downloads++;
            lastEvent = entry.name + " downloaded";
        }
    }

    /** Describes a shared content URI as a downloadable entry (name and size as the provider reports them). */
}
