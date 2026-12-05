package in.rodix.link;

import android.content.Context;
import android.util.Log;

import org.java_websocket.WebSocket;
import org.java_websocket.server.DefaultSSLWebSocketServerFactory;

import java.net.SocketAddress;
import java.nio.channels.ByteChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.SocketChannel;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;

// Who is on each file-server connection and whether they may use it: the mutual-TLS check against
// the paired devices, and the per-request fileaccess permission. Kept apart from LinkFsServer so the
// security decisions are in one short file instead of between the request handlers.
final class LinkFsAuth {
    private static final String TAG = "LinkFsServer";

    private final Context context;

    // SSLEngine per remote socket address, stashed by the SSL factory so onOpen() can read the
    // peer certificate; Java-WebSocket offers no other way to reach the engine from a connection.
    private final Map<String, SSLEngine> pendingEngines = new ConcurrentHashMap<>();
    // Authenticated deviceId per connection, set in onOpen(). Checked before every action.
    private final Map<WebSocket, String> connDeviceId = new ConcurrentHashMap<>();

    // A mounted drive issues hundreds of requests a second while the PC browses, so a granted
    // permission is remembered, keyed by LinkDevicePermissions.version(): any save of the
    // permissions changes the version, so a switch turned off refuses the very next request.
    private final Map<String, Long> permissionGrantedAtVersion = new ConcurrentHashMap<>();

    LinkFsAuth(Context context) {
        this.context = context;
    }


    DefaultSSLWebSocketServerFactory sslFactory(SSLContext sslContext) {
        return new LinkTlsWsFactory(sslContext, pendingEngines, true);
    }

    /** Pulls the peer's TLS certificate out of the SSLEngine that authenticated this connection
     *  and matches it, by pinned fingerprint, against a currently paired device. Returns the
     *  matched deviceId, or null if the connection cannot be attributed to a trusted device. */
    String authenticate(WebSocket conn) {
        SocketAddress addr = conn.getRemoteSocketAddress();
        if (addr == null) return null;
        SSLEngine engine = pendingEngines.remove(addr.toString());
        if (engine == null) return null;
        try {
            String peerFingerprint = LinkTls.fingerprint(LinkPinning.peerLeaf(engine.getSession()));
            // Read fresh for every connection: a store loaded at server start would not know
            // devices paired since (a fresh install pairs after this server is already up).
            for (LinkTrustStore.TrustedDevice dev : LinkTrustStore.getInstance(context).list()) {
                try {
                    if (LinkTls.fingerprint(dev.certificate()).equals(peerFingerprint)) {
                        return dev.deviceId;
                    }
                } catch (Exception unreadable) {
                    // A stored certificate that no longer parses cannot match; try the next device.
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to authenticate FS peer", e);
        }
        return null;
    }

    void bind(WebSocket conn, String deviceId) {
        connDeviceId.put(conn, deviceId);
    }

    /** True if the connection had been authenticated, so its departure is counted exactly once. */
    boolean unbind(WebSocket conn) {
        return connDeviceId.remove(conn) != null;
    }

    // wrapChannel() keeps an engine per accepted socket until onOpen() claims it. A socket that fails
    // the TLS or WebSocket handshake never opens, so its entry is dropped here instead of piling up.
    void forgetEngine(WebSocket conn) {
        SocketAddress addr = conn != null ? conn.getRemoteSocketAddress() : null;
        if (addr != null) pendingEngines.remove(addr.toString());
    }

    /** Checked before every action: the connection's device must have the fileaccess permission. */
    boolean checkPermission(WebSocket conn, String id) {
        String deviceId = connDeviceId.get(conn);
        boolean allowed = false;
        if (deviceId != null) {
            long version = LinkDevicePermissions.version();
            Long grantedAt = permissionGrantedAtVersion.get(deviceId);
            if (grantedAt != null && grantedAt == version) {
                allowed = true;
            } else if (LinkDevicePermissions.check(context, deviceId, "fileaccess")) {
                // The version read before the check: a save racing it leaves a stale entry that
                // the next request re-checks, never one that outlives the save.
                permissionGrantedAtVersion.put(deviceId, version);
                allowed = true;
            } else {
                permissionGrantedAtVersion.remove(deviceId);
            }
        }
        if (allowed) {
            // Keeps the heartbeat to this device at its short interval while the drive is in use.
            LinkSessions.touch(deviceId, LinkSessions.Kind.TRANSFER);
        } else {
            Log.i(TAG, "FS request " + id + " refused: fileaccess is off for " + deviceId);
            LinkFsReplies.sendError(conn, id, "Permission denied (fileaccess disabled for " + deviceId + ")");
            return false;
        }
        return true;
    }
}
