package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;

// Payload transfer for plugins that move bytes rather than JSON (share, link.clipboard.file,
// speed test). The sender opens a one-shot TLS server and announces its port in
// payloadTransferInfo; the receiver connects and checks the server certificate against the
// paired device's pinned fingerprint, and the sender requires a client certificate and serves
// only the pinned certificate of the device the transfer is for.

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;

public class LinkPayloadTransfer {
    public interface UploadListener {
        void onComplete();
        void onError(Exception e);
    }

    public static class UploadHandle {
        public final int port;
        private final SSLServerSocket serverSocket;

        UploadHandle(int port, SSLServerSocket serverSocket) {
            this.port = port;
            this.serverSocket = serverSocket;
        }

        public void cancel() {
            try {
                serverSocket.close();
            } catch (Exception ignored) {
                // The listening socket is already closed, which is the state wanted.
            }
        }
    }

    /** One file's worth of payload bytes for the streaming upload; open() is called once, in order. */
    public interface StreamSource {
        InputStream open() throws java.io.IOException;
        long size();
    }

    public interface ProgressListener {
        void onProgress(long bytesSent);
    }

    public interface StreamHandler {
        void handle(InputStream in) throws Exception;
    }

    /**
     * Sends each source's exact byte count, back to back, to the
     * first client presenting the pinned certificate. Nothing is held in memory. The server gives
     * up (onError) if the right peer has not connected within acceptTimeoutMs.
     */
    public static UploadHandle startUploadStreams(X509Certificate cert, PrivateKey key, String expectedPeerFingerprint,
                                                  java.util.List<StreamSource> sources, long acceptTimeoutMs,
                                                  ProgressListener progress, UploadListener listener) throws Exception {
        if (expectedPeerFingerprint == null) throw new Exception("No pinned certificate for the payload receiver");
        // Only the paired receiver completes the handshake; anyone else is dropped and the wait goes on.
        SSLContext context = LinkPinning.context(cert, key, LinkPinning.exact(expectedPeerFingerprint));
        SSLServerSocket serverSocket = (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0);
        serverSocket.setNeedClientAuth(true);
        int port = serverSocket.getLocalPort();

        LinkExecutors.startLoop("link-payload-upload-stream", () -> {
            try {
                long deadline = System.currentTimeMillis() + acceptTimeoutMs;
                SSLSocket socket;
                while (true) {
                    long remaining = deadline - System.currentTimeMillis();
                    if (remaining <= 0) throw new java.net.SocketTimeoutException("Receiver never connected");
                    serverSocket.setSoTimeout((int) Math.min(remaining, Integer.MAX_VALUE));
                    socket = (SSLSocket) serverSocket.accept();
                    if (completesHandshake(socket, deadline - System.currentTimeMillis())) break;
                    LinkQuiet.close(socket);
                }
                OutputStream out = new BufferedOutputStream(socket.getOutputStream(), 65536);
                byte[] buffer = new byte[65536];
                long sent = 0;
                for (StreamSource source : sources) {
                    long remaining = source.size();
                    InputStream in = source.open();
                    try {
                        while (remaining > 0) {
                            int n = in.read(buffer, 0, (int) Math.min(buffer.length, remaining));
                            if (n < 0) throw new java.io.IOException("A file ended before its announced size");
                            out.write(buffer, 0, n);
                            remaining -= n;
                            sent += n;
                            if (progress != null) progress.onProgress(sent);
                        }
                    } finally {
                        LinkQuiet.close(in);
                    }
                }
                out.flush();
                socket.close();
                listener.onComplete();
            } catch (Exception e) {
                listener.onError(e);
            } finally {
                LinkQuiet.close(serverSocket);
            }
        });

        return new UploadHandle(port, serverSocket);
    }

    /**
     * Connects (the handshake checks the pinned certificate) and hands the
     * socket's input stream to the handler instead of buffering everything.
     */
    public static void downloadStream(String host, int port, X509Certificate cert, PrivateKey key,
                                      String expectedPeerFingerprint, StreamHandler handler) throws Exception {
        SSLContext context = LinkPinning.context(cert, key, LinkPinning.exact(expectedPeerFingerprint));
        // Connect with a deadline: an unreachable or firewalled host would otherwise hang the
        // transfer until the OS gives up, which can take minutes.
        SSLSocket socket = (SSLSocket) context.getSocketFactory().createSocket();
        try {
            socket.connect(new java.net.InetSocketAddress(host, port), 10000);
            socket.setSoTimeout(60000);
            socket.startHandshake();
            handler.handle(new BufferedInputStream(socket.getInputStream(), 131072));
        } finally {
            LinkQuiet.close(socket);
        }
    }

    // The handshake gets a read timeout so a client that stalls it cannot block the real receiver.
    // The pin is checked inside it (LinkPinning.exact), so finishing it means this is the receiver.
    private static boolean completesHandshake(SSLSocket socket, long remainingMs) {
        try {
            if (remainingMs <= 0) return false;
            socket.setSoTimeout((int) Math.max(1, Math.min(10000, remainingMs)));
            socket.startHandshake();
            socket.setSoTimeout(0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

}
