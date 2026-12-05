package in.rodix.link;

import org.java_websocket.server.DefaultSSLWebSocketServerFactory;

import java.nio.channels.ByteChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.SocketChannel;
import java.util.Map;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;

// The TLS factory every WebSocket server in the app uses. The context comes from LinkPinning, so the
// peer's certificate is checked during the handshake; this adds the one thing Java-WebSocket does not
// offer, a way from a connection back to its SSLEngine (to read which key it presented). The engine is
// kept under the socket's remote address until the server's onOpen takes it, or onClose/onError
// forgets it for a socket that never opened.
final class LinkTlsWsFactory extends DefaultSSLWebSocketServerFactory {
    private final Map<String, SSLEngine> pendingEngines;
    private final boolean requireClientCert;

    /**
     * @param requireClientCert true: the handshake itself fails without a client certificate. false:
     *     it is asked for but optional, so onOpen can refuse with the protocol's own close code (4001)
     *     or, for guest tools, admit a guest by PIN alone.
     */
    LinkTlsWsFactory(SSLContext context, Map<String, SSLEngine> pendingEngines, boolean requireClientCert) {
        super(context);
        this.pendingEngines = pendingEngines;
        this.requireClientCert = requireClientCert;
    }

    @Override
    public ByteChannel wrapChannel(SocketChannel channel, SelectionKey key) throws java.io.IOException {
        SSLEngine engine = sslcontext.createSSLEngine();
        engine.setUseClientMode(false);
        if (requireClientCert) engine.setNeedClientAuth(true); else engine.setWantClientAuth(true);
        pendingEngines.put(channel.socket().getRemoteSocketAddress().toString(), engine);
        return new org.java_websocket.SSLSocketChannel2(channel, engine, exec, key);
    }
}
