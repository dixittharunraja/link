package in.rodix.link;

import in.rodix.link.util.LinkQuiet;

import org.java_websocket.WebSocket;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONObject;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.atomic.AtomicInteger;

import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLEngine;

// What the audio relay servers share (LinkAudioSinkServer streams this phone's playback, LinkRemoteMicServer its
// microphone): who may join (one-time tokens for paired devices, PIN-confirmed guests), who has joined, mute,
// and the per-connection TLS engines. One copy, so the admission rules cannot drift apart between the two.
// Each server keeps its own audio pipeline and decides how a listener is admitted and told things.
abstract class LinkAudioRelayServer extends WebSocketServer {
    static class PendingGuest {
        final WebSocket conn;
        final String pin;
        final ScheduledFuture<?> timeoutFuture;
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

    public static class ListenerInfo {
        public final String id;
        public final String label;
        ListenerInfo(String id, String label) {
            this.id = id;
            this.label = label;
        }
    }

    static class RelayAudioFormat {
        final int sampleRate;
        final int channels;
        final int bitsPerSample;
        final boolean isFloat;
        RelayAudioFormat(int sampleRate, int channels, int bitsPerSample, boolean isFloat) {
            this.sampleRate = sampleRate;
            this.channels = channels;
            this.bitsPerSample = bitsPerSample;
            this.isFloat = isFloat;
        }
    }

    static class AdmittedListener {
        final WebSocket conn;
        final String deviceId; // nullable — unset for guests
        final String label;
        final String remoteAddress; // needed so a guest (no deviceId) can still be blocked, by IP
        final byte[] sessionKey; // AES-256-GCM key for this listener's UDP audio frames
        // Built once: a key spec per packet is a needless allocation at 100 packets a second.
        final SecretKeySpec keySpec;
        final AtomicInteger seq = new AtomicInteger(0);
        volatile InetAddress udpAddress; // set once this listener's UDP hello arrives
        volatile int udpPort = -1;
        AdmittedListener(WebSocket conn, String deviceId, String label, String remoteAddress, byte[] sessionKey) {
            this.conn = conn;
            this.deviceId = deviceId;
            this.label = label;
            this.remoteAddress = remoteAddress;
            this.sessionKey = sessionKey;
            this.keySpec = new SecretKeySpec(sessionKey, "AES");
        }
    }

    // Token -> the device it was issued for, so admit() can label the listener by its name.
    static class TokenEntry {
        final String deviceId;
        final String deviceName;
        TokenEntry(String deviceId, String deviceName) {
            this.deviceId = deviceId;
            this.deviceName = deviceName;
        }
    }

    /** What the UI's Block button (AudioListenerRow.tsx) needs; deviceId is null for guests. */
    public static class ListenerBlockInfo {
        public final String deviceId;
        public final String remoteAddress;
        ListenerBlockInfo(String deviceId, String remoteAddress) {
            this.deviceId = deviceId;
            this.remoteAddress = remoteAddress;
        }
    }

    final Map<String, AdmittedListener> admittedListeners = new ConcurrentHashMap<>();

    final Map<String, PendingGuest> pendingGuests = new ConcurrentHashMap<>();

    final Map<String, TokenEntry> validTokens = new ConcurrentHashMap<>();

    // SSLEngine per remote socket address, stashed in wrapChannel() so onOpen() can read the peer
    // certificate; Java-WebSocket offers no other way to reach the engine from a connection.
    final Map<String, SSLEngine> pendingEngines = new ConcurrentHashMap<>();

    volatile boolean muted = false;

    LinkAudioRelayServer(InetSocketAddress address) {
        super(address);
        // Small audio frames: send each at once rather than batching them (Nagle), which adds delay.
        setTcpNoDelay(true);
    }

    /** Lets a listener in: sets up its session and tells it so. */
    abstract void admit(String connId, WebSocket conn, String label, String deviceId, String remoteAddress);

    /** Sends a control message to every admitted listener. */
    abstract void broadcastJson(JSONObject obj) throws Exception;

    /** Issues a one-time join token. deviceName is only used as the listener's display label. */
    public String issueToken(String deviceId, String deviceName) {
        byte[] randomBytes = new byte[16];
        new SecureRandom().nextBytes(randomBytes);
        StringBuilder sb = new StringBuilder();
        for (byte b : randomBytes) sb.append(String.format("%02x", b));
        String token = sb.toString();
        validTokens.put(token, new TokenEntry(deviceId, deviceName));
        return token;
    }

    public ListenerBlockInfo getListenerBlockInfo(String connId) {
        AdmittedListener l = admittedListeners.get(connId);
        return l != null ? new ListenerBlockInfo(l.deviceId, l.remoteAddress) : null;
    }

    public void setMuted(boolean muted) {
        this.muted = muted;
        LinkQuiet.bestEffort(() -> broadcastJson(new JSONObject().put("type", "hostMuted").put("muted", muted)));
    }

    public boolean isMuted() {
        return muted;
    }

    public void acceptGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending == null) return;
        pending.timeoutFuture.cancel(false);
        admit(connId, pending.conn, pending.deviceName, null, pending.remoteAddress);
    }

    public void rejectGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending == null) return;
        pending.timeoutFuture.cancel(false);
        LinkQuiet.close(pending.conn, 4007, "rejected by host");
    }

    public String getPendingGuestRemoteAddress(String connId) {
        PendingGuest pending = pendingGuests.get(connId);
        return pending != null ? pending.remoteAddress : null;
    }

    public List<ListenerInfo> listenersSnapshot() {
        List<ListenerInfo> out = new ArrayList<>();
        for (Map.Entry<String, AdmittedListener> e : admittedListeners.entrySet()) {
            out.add(new ListenerInfo(e.getKey(), e.getValue().label));
        }
        return out;
    }

    /** Disconnects one listener; it is removed from admittedListeners in onClose(). */
    public void kickListener(String connId) {
        AdmittedListener l = admittedListeners.get(connId);
        if (l == null) return;
        LinkQuiet.close(l.conn, 1000, "removed by host");
    }

    // wrapChannel() keeps an engine per accepted socket until onOpen() claims it. A socket that fails
    // the TLS or WebSocket handshake never opens, so its entry is dropped here instead of piling up.
    void forgetEngine(WebSocket conn) {
        SocketAddress addr = conn != null ? conn.getRemoteSocketAddress() : null;
        if (addr != null) pendingEngines.remove(addr.toString());
    }


}
