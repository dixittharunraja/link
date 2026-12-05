package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;

// TLS transport, the Java counterpart of desktop's core/transport.rs. Java sockets are blocking,
// so each connection gets its own reader thread. Trust model: trust-on-first-use with pinned
// certificates.

import org.json.JSONObject;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class LinkTransport {
    // TCP port of the TLS control channel. Discovery broadcasts on UDP 1716 (LinkDiscovery,
    // core/discovery.rs) and the input relay listens on UDP 1717. Other device-sync apps use the
    // same ports, so Link cannot run beside them on one device.
    public static final int LINK_PORT = 1739;
    // Port layout matches desktop. LINK_PORT + 2 is the File System WebSocket server (LinkFsServer).
    // Audio Relay control channel (TLS WebSocket); matches AUDIO_SINK_PORT in core/audio_sink.rs.
    public static final int AUDIO_RELAY_PORT = LINK_PORT + 3;
    // Audio Relay audio frames over UDP, avoiding TCP head-of-line blocking; matches
    // AUDIO_SINK_UDP_PORT.
    public static final int AUDIO_RELAY_UDP_PORT = AUDIO_RELAY_PORT + 1;
    // Portal Mode file transfer with unpaired guests, kept apart from the trusted connection;
    // matches PORTAL_PORT in core/portal.rs.
    public static final int PORTAL_TRANSFER_PORT = LINK_PORT + 7;
    // Walkie Talkie signaling for unpaired guests (manual IP + PIN). Paired devices signal over
    // the main connection, and the audio itself is WebRTC in the WebView. Matches desktop's
    // WALKIE_TALKIE_PORT.
    public static final int WALKIE_TALKIE_PORT = LINK_PORT + 8;
    public static final int JOYSTICK_PORT = LINK_PORT + 9;
    public static final int INPUT_GUEST_PORT = LINK_PORT + 10;
    public static final String PACKET_TYPE_IDENTITY = "link.identity";
    // Transport-level liveness packet (TCP keepalive is too slow to detect a dead peer); handled
    // here rather than passed to onPacket. Matches PACKET_TYPE_HEARTBEAT in core/packet.rs.
    public static final String PACKET_TYPE_HEARTBEAT = "link.heartbeat";
    // A connection silent this long loses a duplicate-connection tie-break to a fresh one, and is
    // dropped when the peer turns up at another address. Above the idle heartbeat interval
    // (LinkHeartbeat.IDLE_INTERVAL_MS, 25 s), so a live idle connection between two heartbeats is
    // never taken for a dead one.
    public static final long STALE_AFTER_MS = 60_000;
    // A read that blocks this long ends the connection. The heartbeat cycle normally closes a silent
    // connection after LinkHeartbeat.DEAD_AFTER_MS (80 s); this also covers a socket that never
    // finishes its TLS handshake or never identifies itself (the cycle only sees identified peers).
    static final int READ_TIMEOUT_MS = 85_000;
    // A connection that has not identified itself by then is closed (matches IDENTIFY_TIMEOUT in
    // core/transport.rs), and at most this many inbound ones may be waiting to do so.
    static final long IDENTIFY_TIMEOUT_MS = 30000;
    static final int MAX_UNIDENTIFIED = 32;

    private static final java.security.SecureRandom TOKEN_RANDOM = new java.security.SecureRandom();

    /** A fresh 256-bit secret as 64 hex characters, for the UDP input relay: the receiver hands one
     *  to each sender over TLS, and both derive the datagram key from it (LinkInputCrypto,
     *  core/input_relay.rs). It never travels over UDP. */
    static String newInputToken() {
        byte[] bytes = new byte[32];
        TOKEN_RANDOM.nextBytes(bytes);
        StringBuilder hex = new StringBuilder(64);
        for (byte b : bytes) hex.append(String.format("%02x", b & 0xff));
        return hex.toString();
    }

    public interface ConnectionListener {
        void onIdentity(LinkIdentity.Identity identity, X509Certificate peerCert);
        void onPacket(LinkPacket packet);
        void onHeartbeat(String poolHash);
        void onClose();
    }

    /** Wraps one live TLS socket to a peer — either direction. */
    public static class PeerConnection {
        private final SSLSocket socket;
        private final LinkIdentity.Identity myIdentity;
        private final LinkPacket.StreamReader reader = new LinkPacket.StreamReader();
        private volatile ConnectionListener listener;
        public volatile LinkIdentity.Identity peerIdentity;
        public volatile X509Certificate peerCert;
        /** The peer's IP, regardless of which side dialed — needed for e.g. downloading a payload the peer announced. */
        public final String remoteAddress;
        private final AtomicBoolean closed = new AtomicBoolean(false);
        private final ExecutorService writeExecutor = LinkExecutors.newSerial("link-conn-writer");
        private final boolean isOutgoing;
        /** Timestamp of the last inbound byte, of any kind — used to detect a dead peer ourselves instead of waiting on TCP keepalive.
         *  Set only by the reader: this side's own sends (heartbeats included) prove nothing about the peer. */
        public volatile long lastRxAt = System.currentTimeMillis();
        /** When this side last wrote anything on the connection; a heartbeat goes out only after the
         *  current interval without one (LinkHeartbeat). */
        public volatile long lastTxAt = System.currentTimeMillis();
        /** The heartbeat interval in force for this connection, set by the heartbeat cycle. Replies to
         *  the peer's heartbeats follow the same rule, so neither side sends more than one per interval. */
        volatile long heartbeatIntervalMs = LinkHeartbeat.IDLE_INTERVAL_MS;
        public java.util.concurrent.Callable<String> poolHashProvider;
        private final long openedAt = System.currentTimeMillis();
        // An inbound connection's place among those not yet identified (Server); given back once.
        private volatile Runnable releaseSlot;

        private void releaseSlot() {
            Runnable release = releaseSlot;
            releaseSlot = null;
            if (release != null) release.run();
        }

        PeerConnection(SSLSocket socket, LinkIdentity.Identity myIdentity, boolean isOutgoing) {
            this.socket = socket;
            this.myIdentity = myIdentity;
            this.isOutgoing = isOutgoing;
            this.remoteAddress = socket.getInetAddress() != null ? socket.getInetAddress().getHostAddress() : null;
        }

        /** Completes the TLS handshake now (it otherwise runs on first use), so a pin failure is
         *  reported to whoever dialled. */
        void handshake() throws java.io.IOException {
            try {
                socket.startHandshake();
            } catch (java.io.IOException e) {
                LinkQuiet.close(socket);
                throw e;
            }
        }

        public boolean isOutgoing() {
            return isOutgoing;
        }

        void start(ConnectionListener listener) {
            this.listener = listener;
            sendIdentity();
            if (LinkExecutors.startLoop("link-conn-reader", this::readLoop) == null) close();
        }

        private void sendIdentity() {
            try {
                JSONObject body = myIdentity.toJson();
                send(new LinkPacket(PACKET_TYPE_IDENTITY, body));
            } catch (Exception e) {
                close();
            }
        }

        private void readLoop() {
            try {
                InputStream in = socket.getInputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) != -1) {
                    lastRxAt = System.currentTimeMillis();
                    // However it trickles bytes, a peer gets IDENTIFY_TIMEOUT_MS to say who it is.
                    if (peerIdentity == null && lastRxAt - openedAt > IDENTIFY_TIMEOUT_MS) {
                        android.util.Log.w("LinkTransport", "Peer never identified itself; closing");
                        break;
                    }
                    // push() throws once a line runs past the limit, which ends this connection.
                    for (LinkPacket packet : reader.push(buf, n)) {
                        if (packet.type.equals(PACKET_TYPE_IDENTITY)) {
                            handleIdentity(packet);
                            if (peerIdentity != null) reader.setLimit(LinkPacket.MAX_LINE);
                        } else if (packet.type.equals(PACKET_TYPE_HEARTBEAT)) {
                            String poolHash = packet.body != null ? packet.body.optString("poolHash", null) : null;
                            if (listener != null) {
                                listener.onHeartbeat(poolHash);
                            }
                            boolean isReply = packet.body != null && packet.body.optBoolean("reply", false);
                            if (!isReply && System.currentTimeMillis() - lastTxAt >= heartbeatIntervalMs) {
                                String myHash = null;
                                if (poolHashProvider != null) {
                                    // Without a hash the reply still keeps the link alive; the pools compare next time.
                                    try { myHash = poolHashProvider.call(); } catch (Exception e) {
                                        android.util.Log.w("LinkTransport", "Could not compute the pool hash", e);
                                    }
                                }
                                sendHeartbeat(true, myHash);
                            }
                        } else {
                            listener.onPacket(packet);
                        }
                    }
                }
            } catch (Exception e) {
                android.util.Log.e("LinkTransport", "readLoop error", e);
            }
            close();
        }

        private void handleIdentity(LinkPacket packet) {
            try {
                LinkIdentity.Identity claimed = LinkIdentity.Identity.fromJson(packet.body);
                // The id keys the trust store, the permission file and the guest stand-ins
                // ("guest-rc:..."), so a malformed or reserved one is refused before anything uses it.
                if (!LinkIdentity.isValidDeviceId(claimed.deviceId)) {
                    android.util.Log.w("LinkTransport", "Refused a connection with an invalid device id");
                    close();
                    return;
                }
                // The trust manager already checked this certificate against the connection's pin
                // (LinkPinning); here it is only bound to the id the peer claims.
                X509Certificate leaf = LinkPinning.peerLeafOrNull(socket);
                if (leaf == null) {
                    android.util.Log.w("LinkTransport", "Refused a connection that presented no certificate");
                    close();
                    return;
                }
                peerIdentity = claimed;
                peerCert = leaf;
                releaseSlot();
                listener.onIdentity(peerIdentity, peerCert);
            } catch (Exception e) {
                android.util.Log.e("LinkTransport", "handleIdentity error", e);
                close();
            }
        }

        public void send(LinkPacket packet) {
            // close() shuts down writeExecutor, so a send racing a close would throw an uncaught
            // RejectedExecutionException. Such sends are dropped; there is nothing to deliver to.
            if (closed.get()) return;
            try {
                writeExecutor.execute(() -> {
                    try {
                        OutputStream out = socket.getOutputStream();
                        out.write(packet.serialize());
                        out.flush();
                        lastTxAt = System.currentTimeMillis();
                    } catch (Exception e) {
                        android.util.Log.e("LinkTransport", "send error", e);
                        close();
                    }
                });
            } catch (java.util.concurrent.RejectedExecutionException e) {
                // Closed between the check above and execute(); drop the packet.
            }
        }

        public void sendHeartbeat() {
            sendHeartbeat(false, null);
        }

        public void sendHeartbeat(boolean isReply) {
            sendHeartbeat(isReply, null);
        }

        public void sendHeartbeat(boolean isReply, String poolHash) {
            try {
                JSONObject body = new JSONObject();
                body.put("reply", isReply);
                if (poolHash != null) body.put("poolHash", poolHash);
                send(new LinkPacket(PACKET_TYPE_HEARTBEAT, body));
            } catch (org.json.JSONException ignored) {
                // put() with a boolean or a non-null string cannot fail; send() reports its own errors.
            }
        }

        /** True if nothing at all has arrived from the peer in longer than timeoutMs — treat as dead. */
        public boolean isStale(long timeoutMs) {
            return System.currentTimeMillis() - lastRxAt > timeoutMs;
        }

        public void closeGracefully() {
            releaseSlot();
            if (closed.compareAndSet(false, true)) {
                writeExecutor.execute(() -> {
                    LinkQuiet.close(socket);
                    writeExecutor.shutdown();
                });
                if (listener != null) listener.onClose();
            }
        }

        public void close() {
            releaseSlot();
            if (closed.compareAndSet(false, true)) {
                LinkQuiet.close(socket);
                writeExecutor.shutdown();
                if (listener != null) listener.onClose();
            }
        }
    }

    public interface ServerListener {
        void onConnection(PeerConnection connection);
    }

    public static class Server {
        /** Pause after a failed accept, so a broken socket cannot spin the accept loop. */
        private static final long ACCEPT_RETRY_MS = 200;
        private final SSLServerSocket serverSocket;
        // Read for every accepted connection, so a rename reaches new connections.
        private volatile LinkIdentity.Identity myIdentity;
        private volatile boolean running = true;
        // Accepted connections that have not identified themselves yet.
        private final java.util.concurrent.atomic.AtomicInteger unidentified = new java.util.concurrent.atomic.AtomicInteger();

        public void updateMyIdentity(LinkIdentity.Identity newIdentity) {
            this.myIdentity = newIdentity;
        }

        public Server(X509Certificate cert, PrivateKey key, LinkIdentity.Identity myIdentity, int port, ServerListener listener) throws Exception {
            this.myIdentity = myIdentity;
            // Any certificate may knock: pairing is how a new one becomes trusted, and LinkPeerSession
            // binds a known device's id to its pinned key. A missing certificate fails the handshake.
            SSLContext context = LinkPinning.context(cert, key, LinkPinning.presented());
            serverSocket = (SSLServerSocket) context.getServerSocketFactory().createServerSocket();
            serverSocket.setReuseAddress(true);
            serverSocket.bind(new java.net.InetSocketAddress(port));
            LinkPinning.configureServer(serverSocket);
            // Request the client certificate (as desktop's AnyClientCert does); without it the
            // client never presents one and getPeerCertificates() throws.
            serverSocket.setWantClientAuth(true);

            LinkExecutors.startLoop("link-server-accept", () -> {
                while (running) {
                    try {
                        SSLSocket socket = (SSLSocket) serverSocket.accept();
                        if (unidentified.incrementAndGet() > MAX_UNIDENTIFIED) {
                            unidentified.decrementAndGet();
                            android.util.Log.w("LinkTransport", "Refusing a connection: too many have not identified themselves");
                            LinkQuiet.close(socket);
                            continue;
                        }
                        PeerConnection conn;
                        try {
                            LinkPinning.restrictProtocols(socket);
                            socket.setTcpNoDelay(true);
                            enableKeepAlive(socket);
                            socket.setSoTimeout(READ_TIMEOUT_MS);
                            conn = new PeerConnection(socket, this.myIdentity, false);
                        } catch (Exception e) {
                            unidentified.decrementAndGet();
                            LinkQuiet.close(socket);
                            continue;
                        }
                        conn.releaseSlot = unidentified::decrementAndGet;
                        listener.onConnection(conn);
                    } catch (Exception e) {
                        if (!running) break;
                        // Keep accepting: one bad connection must not stop the server. But a socket that fails
                        // every time (the network went away under it) would otherwise spin this loop flat out,
                        // so it is logged and given a moment.
                        android.util.Log.w("LinkTransport", "accept failed: " + e);
                        try {
                            Thread.sleep(ACCEPT_RETRY_MS);
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                            break;
                        }
                    }
                }
            });
        }

        public void stop() {
            running = false;
            LinkQuiet.close(serverSocket);
        }
    }

    // TCP keepalive as a backstop to the heartbeat, with the timings core/transport.rs uses: probes
    // start after 30 s idle and repeat every 10 s. Without the per-socket values the kernel default
    // is two hours, which would make keepalive useless here.
    static final int KEEPALIVE_IDLE_S = 30;
    static final int KEEPALIVE_INTERVAL_S = 10;
    static final int KEEPALIVE_PROBES = 3;
    // Linux socket option numbers (include/uapi/linux/tcp.h); OsConstants does not expose them publicly.
    private static final int TCP_KEEPIDLE = 4;
    private static final int TCP_KEEPINTVL = 5;
    private static final int TCP_KEEPCNT = 6;

    static void enableKeepAlive(java.net.Socket socket) {
        try {
            socket.setKeepAlive(true);
        } catch (Exception e) {
            return;
        }
        // The timings go on the file descriptor; a dup of it shares the same socket.
        try (android.os.ParcelFileDescriptor pfd = android.os.ParcelFileDescriptor.fromSocket(socket)) {
            java.io.FileDescriptor fd = pfd.getFileDescriptor();
            android.system.Os.setsockoptInt(fd, android.system.OsConstants.IPPROTO_TCP, TCP_KEEPIDLE, KEEPALIVE_IDLE_S);
            android.system.Os.setsockoptInt(fd, android.system.OsConstants.IPPROTO_TCP, TCP_KEEPINTVL, KEEPALIVE_INTERVAL_S);
            android.system.Os.setsockoptInt(fd, android.system.OsConstants.IPPROTO_TCP, TCP_KEEPCNT, KEEPALIVE_PROBES);
        } catch (Throwable e) {
            // Keepalive stays on with the system timings; the heartbeat still notices a dead peer.
            android.util.Log.d("LinkTransport", "Could not set keepalive timings: " + e);
        }
    }

    // The default TCP connect timeout can be tens of seconds for an unreachable peer, which would
    // stall discovery's periodic reconnect attempts. A plain socket is connected with a short
    // timeout first and then upgraded to TLS.
    private static final int CONNECT_TIMEOUT_MS = 4000;

    /** Dials a peer. With expectedFingerprint (a paired device) the handshake fails unless the peer
     *  holds that key; without it (pairing, a typed address) any certificate is let through to the
     *  identity exchange, where pairing or the trust store decides. */
    public static PeerConnection connectToPeer(String host, int port, X509Certificate cert, PrivateKey key, LinkIdentity.Identity myIdentity,
                                               String expectedFingerprint) throws Exception {
        SSLContext context = LinkPinning.context(cert, key, expectedFingerprint != null
                ? LinkPinning.exact(expectedFingerprint) : LinkPinning.presented());
        java.net.Socket rawSocket = new java.net.Socket();
        rawSocket.setTcpNoDelay(true);
        enableKeepAlive(rawSocket);
        rawSocket.connect(new java.net.InetSocketAddress(host, port), CONNECT_TIMEOUT_MS);
        SSLSocket socket = (SSLSocket) context.getSocketFactory().createSocket(rawSocket, host, port, true);
        LinkPinning.restrictProtocols(socket);
        socket.setTcpNoDelay(true);
        socket.setSoTimeout(READ_TIMEOUT_MS);
        return new PeerConnection(socket, myIdentity, true);
    }
}
