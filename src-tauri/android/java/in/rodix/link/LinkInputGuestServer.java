package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.security.LinkPolicy;
import in.rodix.link.crypto.LinkGuestCode;

import android.content.Context;
import android.util.Log;

import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.DefaultSSLWebSocketServerFactory;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONObject;

import java.net.InetSocketAddress;
import java.nio.channels.ByteChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.SocketChannel;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLPeerUnverifiedException;

/**
 * Accepts temporary guest sessions for Presenter and Remote Input (touchpad, pointer, stylus)
 * from devices that are not necessarily paired with this one.
 */
public class LinkInputGuestServer extends WebSocketServer {
    private static final String TAG = "LinkInputGuestServer";
    private static final long GUEST_CONFIRM_TIMEOUT_MS = 60000;

    public interface Listener {
        void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName, String mode);
        void onGuestJoined(String remoteAddress, String deviceName, String mode);
        void onGuestLeft(String remoteAddress);
        /** A packet an admitted remote-control guest sent over its socket. */
        void onGuestPacket(String remoteAddress, String packetType, String bodyJson);
        void onError(String message);
        // Fires once the server is actually bound. WebSocketServer.start() returns before the
        // bind happens on its own thread, so a bind failure is only reported via onError.
        void onStarted();
    }

    public static class GuestInfo {
        public final String ip;
        public final String name;
        public final String mode;
        GuestInfo(String ip, String name, String mode) {
            this.ip = ip;
            this.name = name;
            this.mode = mode;
        }
    }

    private static class PendingGuest {
        final WebSocket conn;
        final String pin;
        final String mode;
        final ScheduledFuture<?> timeoutFuture;
        final String remoteAddress;
        final String deviceName;
        PendingGuest(WebSocket conn, String pin, String mode, ScheduledFuture<?> timeoutFuture, String remoteAddress, String deviceName) {
            this.conn = conn;
            this.pin = pin;
            this.mode = mode;
            this.timeoutFuture = timeoutFuture;
            this.remoteAddress = remoteAddress;
            this.deviceName = deviceName;
        }
    }

    private static class AdmittedGuest {
        final WebSocket conn;
        final String remoteAddress;
        final String deviceName;
        final String mode;
        // Secret the guest's UDP input lines must carry (see LinkInputRelay.startInputUdpServer).
        final String inputToken;
        AdmittedGuest(WebSocket conn, String remoteAddress, String deviceName, String mode, String inputToken) {
            this.conn = conn;
            this.remoteAddress = remoteAddress;
            this.deviceName = deviceName;
            this.mode = mode;
            this.inputToken = inputToken;
        }
    }

    private final Context context;
    private final Listener listener;
    private final ScheduledExecutorService scheduler = LinkExecutors.newScheduler("link-input-guest-server-timer");

    private final Map<String, PendingGuest> pendingGuests = new ConcurrentHashMap<>();
    private final Map<String, AdmittedGuest> admittedGuests = new ConcurrentHashMap<>();
    private final LinkPolicy.RateLimiter promptLimiter = new LinkPolicy.RateLimiter(5, 60_000);
    private final Map<WebSocket, String> connIds = new ConcurrentHashMap<>();
    private final Map<String, SSLEngine> pendingEngines = new ConcurrentHashMap<>();


    private final String hostDeviceType;

    public LinkInputGuestServer(Context context, int port, X509Certificate myCert, PrivateKey myKey, String hostDeviceType, Listener listener) throws Exception {
        super(new InetSocketAddress(port));
        // Application context: this object outlives the activity in a static field (see its owner).
        this.context = context.getApplicationContext();
        this.listener = listener;
        this.hostDeviceType = hostDeviceType != null ? hostDeviceType : "phone";

        SSLContext sslContext = LinkPinning.context(myCert, myKey, LinkPinning.presented());
        setWebSocketFactory(new LinkTlsWsFactory(sslContext, pendingEngines, false));
        setReuseAddr(true);
        // Each touch and key is a tiny message; send it at once rather than batching it (Nagle).
        setTcpNoDelay(true);
    }

    private final Map<WebSocket, byte[]> peerKeysByConn = new ConcurrentHashMap<>();
    // The guest code of each connection's TLS session, exported once the handshake is done (see LinkGuestCode).
    private final Map<WebSocket, String> guestCodesByConn = new ConcurrentHashMap<>();

    private final java.util.Map<WebSocket, String> guestTokens = new java.util.concurrent.ConcurrentHashMap<>();

    @Override
    public void onOpen(WebSocket conn, ClientHandshake handshake) {
        String presentedToken = LinkGuestAccess.tokenFromDescriptor(handshake.getResourceDescriptor());
        if (presentedToken != null) guestTokens.put(conn, presentedToken);
        String connId = UUID.randomUUID().toString();
        connIds.put(conn, connId);

        // Matched only by this connection's own address: any other engine belongs to another
        // client, and taking it would hand this one that client's certificate and PIN.
        String socketKey = conn.getRemoteSocketAddress() != null ? conn.getRemoteSocketAddress().toString() : "";
        SSLEngine engine = pendingEngines.remove(socketKey);
        if (engine != null) {
            try {
                peerKeysByConn.put(conn, LinkPinning.peerLeaf(engine.getSession()).getPublicKey().getEncoded());
                String guestCode = LinkGuestCode.of(engine);
                if (guestCode != null) guestCodesByConn.put(conn, guestCode);
            } catch (SSLPeerUnverifiedException ignored) {
                // No client certificate: this guest is identified by its PIN only.
            }
        }
    }

    @Override
    public void onClose(WebSocket conn, int code, String reason, boolean remote) {
        guestTokens.remove(conn);
        peerKeysByConn.remove(conn);
        guestCodesByConn.remove(conn);
        if (conn.getRemoteSocketAddress() != null) {
            pendingEngines.remove(conn.getRemoteSocketAddress().toString());
        }
        String connId = connIds.remove(conn);
        if (connId != null) {
            PendingGuest pending = pendingGuests.remove(connId);
            if (pending != null && pending.timeoutFuture != null) {
                pending.timeoutFuture.cancel(false);
            }
        }

        for (Map.Entry<String, AdmittedGuest> entry : admittedGuests.entrySet()) {
            if (entry.getValue().conn == conn) {
                String ip = entry.getKey();
                admittedGuests.remove(ip);
                if (listener != null) listener.onGuestLeft(ip);
                break;
            }
        }
    }

    @Override
    public void onMessage(WebSocket conn, String message) {
        try {
            JSONObject obj = new JSONObject(message);
            String type = obj.optString("type");

            if ("join-guest".equals(type)) {
                handleJoinGuest(conn, obj);
            } else if ("packet".equals(type)) {
                for (AdmittedGuest guest : admittedGuests.values()) {
                    if (guest.conn == conn && "remotecontrol".equals(guest.mode) && listener != null) {
                        JSONObject body = obj.optJSONObject("body");
                        listener.onGuestPacket(guest.remoteAddress, obj.optString("packetType"), body != null ? body.toString() : "{}");
                        break;
                    }
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "Error handling message", e);
        }
    }

    @Override
    public void onError(WebSocket conn, Exception ex) {
        Log.e(TAG, "WebSocket error", ex);
        if (listener != null) listener.onError(ex != null ? ex.getMessage() : "Unknown error");
    }

    @Override
    public void onStart() {
        Log.i(TAG, "LinkInputGuestServer started on port " + getPort());
        if (listener != null) listener.onStarted();
    }

    private void handleJoinGuest(WebSocket conn, JSONObject msg) {
        String connId = connIds.get(conn);
        if (connId == null) return;

        String remoteAddress = null;
        if (conn.getRemoteSocketAddress() != null) {
            remoteAddress = conn.getRemoteSocketAddress().getAddress().getHostAddress();
        }
        if (remoteAddress == null) remoteAddress = "unknown";

        byte[] peerPublicKeyDer = peerKeysByConn.remove(conn);
        if (peerPublicKeyDer == null) {
            String socketKey = conn.getRemoteSocketAddress() != null ? conn.getRemoteSocketAddress().toString() : "";
            SSLEngine engine = pendingEngines.remove(socketKey);
            if (engine != null) {
                try {
                    peerPublicKeyDer = LinkPinning.peerLeaf(engine.getSession()).getPublicKey().getEncoded();
                    String guestCode = LinkGuestCode.of(engine);
                    if (guestCode != null) guestCodesByConn.put(conn, guestCode);
                } catch (SSLPeerUnverifiedException ignored) {
                    // No client certificate: this guest is identified by its PIN only.
                }
            }
        }

        if (peerPublicKeyDer == null) {
            conn.close(4001, "no client certificate presented");
            return;
        }

        String deviceName = msg.optString("deviceName", "Remote Controller");
        String mode = msg.optString("mode", "touchpad");
        // Extend Screen targets computers only. Every scanner in the app accepts the same QR code, so a
        // phone host can be reached here by mistake. Presenter, remote input and remote control all work
        // on a phone (the pointer dot is drawn by LinkPresenterOverlay, input goes through accessibility).
        if ("extendscreen".equals(mode) && "phone".equals(hostDeviceType)) {
            conn.close(4011, "unsupported target");
            return;
        }
        // A paired device has already been vouched for; only strangers get the PIN prompt.
        LinkTrustStore.TrustedDevice trusted = LinkTrustStore.getInstance(context).findByPublicKey(peerPublicKeyDer);
        if (trusted != null) {
            // ...but only while that device's own switch for the mode is on (core/input_guest.rs).
            if (!LinkDevicePermissions.check(context, trusted.deviceId, LinkPolicy.guestModePermission(mode))) {
                LinkQuiet.close(conn, 4007, "not allowed");
                return;
            }
            pairedDeviceByAddress.put(remoteAddress, trusted.deviceId);
            admit(conn, remoteAddress, deviceName, mode);
            return;
        }
        pairedDeviceByAddress.remove(remoteAddress);
        String pin = guestCodesByConn.get(conn);
        if (pin == null) {
            conn.close(4002, "invalid certificate");
            return;
        }
        LinkPairingWindow.Admission admission = LinkGuestAccess.admit(getPort(), guestTokens.remove(conn));
        if (LinkGuestAccess.refuses(admission)) {
            if (admission == LinkPairingWindow.Admission.CONFLICT) LinkGuestAccess.reportConflict(deviceName);
            LinkQuiet.close(conn, 4007, "refused");
            return;
        }
        // A stranger can reconnect in a loop; cap how often one address may put a prompt on screen.
        if (admission != LinkPairingWindow.Admission.QR && !promptLimiter.tryAcquire(remoteAddress, System.currentTimeMillis())) {
            LinkQuiet.close(conn, 4007, "too many requests, try again in a minute");
            return;
        }
        String uiPin = admission == LinkPairingWindow.Admission.QR ? "" : pin;

        final String finalIp = remoteAddress;
        ScheduledFuture<?> timeout = scheduler.schedule(() -> {
            pendingGuests.remove(connId);
            LinkQuiet.close(conn, 4006, "confirmation timed out");
        }, GUEST_CONFIRM_TIMEOUT_MS, TimeUnit.MILLISECONDS);

        pendingGuests.put(connId, new PendingGuest(conn, uiPin, mode, timeout, finalIp, deviceName));

        try {
            JSONObject pinMsg = new JSONObject();
            pinMsg.put("type", "pin");
            pinMsg.put("code", pin);
            conn.send(pinMsg.toString());
        } catch (Exception ignored) {
            // The guest may already have disconnected; its pending entry times out.
        }

        if (listener != null) {
            listener.onGuestPinPending(connId, uiPin, finalIp, deviceName, mode);
        }
    }

    public synchronized boolean acceptGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending == null) return false;
        if (pending.timeoutFuture != null) pending.timeoutFuture.cancel(false);
        admit(pending.conn, pending.remoteAddress, pending.deviceName, pending.mode);
        return true;
    }

    private synchronized void admit(WebSocket conn, String remoteAddress, String deviceName, String mode) {
        String inputToken = LinkTransport.newInputToken();
        admittedGuests.put(remoteAddress, new AdmittedGuest(conn, remoteAddress, deviceName, mode, inputToken));

        try {
            JSONObject res = new JSONObject();
            res.put("type", "admitted");
            res.put("mode", mode);
            res.put("inputToken", inputToken);
            // Lets the guest UI (e.g. PresenterOverlay) choose its layout for the target type.
            res.put("hostDeviceType", hostDeviceType);
            conn.send(res.toString());
        } catch (Exception ignored) {
            // The guest may already have disconnected; onClose clears its slot.
        }

        if (listener != null) {
            listener.onGuestJoined(remoteAddress, deviceName, mode);
        }
    }

    /** Sends a packet to an admitted remote-control guest, wrapped the way the guest unwraps it. */
    public void sendPacket(String remoteAddress, LinkPacket packet) {
        AdmittedGuest guest = admittedGuests.get(remoteAddress);
        if (guest == null || !guest.conn.isOpen()) return;
        LinkQuiet.bestEffort(() -> guest.conn.send(new JSONObject().put("type", "packet").put("packetType", packet.type).put("body", packet.body).toString()));
    }

    public void rejectGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending == null) return;
        if (pending.timeoutFuture != null) pending.timeoutFuture.cancel(false);
        LinkQuiet.close(pending.conn, 4007, "rejected by host");
    }

    public void blockGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending == null) return;
        if (pending.timeoutFuture != null) pending.timeoutFuture.cancel(false);
        LinkQuiet.close(pending.conn, 4010, "blocked");
    }

    public void kickGuest(String ip) {
        AdmittedGuest guest = admittedGuests.remove(ip);
        pairedDeviceByAddress.remove(ip);
        if (guest != null) {
            LinkQuiet.close(guest.conn, 1000, "removed by host");
            if (listener != null) listener.onGuestLeft(ip);
        }
    }

    // The paired device a guest at this address is, when it is one: its own switches then apply,
    // re-checked on every input and enforced again when they change (revokeFor).
    private final Map<String, String> pairedDeviceByAddress = new ConcurrentHashMap<>();

    /** False while a paired device joined as this guest has the mode's switch off. */
    private boolean pairedSwitchAllows(AdmittedGuest guest) {
        String deviceId = pairedDeviceByAddress.get(guest.remoteAddress);
        return deviceId == null || LinkDevicePermissions.check(context, deviceId, LinkPolicy.guestModePermission(guest.mode));
    }

    /** Ends the guest sessions of a paired device whose switch for them is now off. */
    public void revokeFor(String deviceId) {
        for (AdmittedGuest guest : new ArrayList<>(admittedGuests.values())) {
            if (deviceId.equals(pairedDeviceByAddress.get(guest.remoteAddress)) && !pairedSwitchAllows(guest)) {
                kickGuest(guest.remoteAddress);
            }
        }
    }

    /** The mode of the guest admitted at this address with this UDP input token, or null.
     *  Mirrors input_guest_mode() in core/input_guest.rs. */
    public String modeForToken(String remoteAddress, String token) {
        if (remoteAddress == null || token == null) return null;
        AdmittedGuest guest = admittedGuests.get(remoteAddress);
        return guest != null && guest.inputToken.equals(token) && pairedSwitchAllows(guest) ? guest.mode : null;
    }

    /** The mode the guest at this address was admitted in, or null when none is admitted there.
     *  The authority on what an unpaired guest may do; its stand-in device id is only a label. */
    public String admittedMode(String remoteAddress) {
        if (remoteAddress == null) return null;
        AdmittedGuest guest = admittedGuests.get(remoteAddress);
        return guest != null && guest.conn.isOpen() && pairedSwitchAllows(guest) ? guest.mode : null;
    }

    /** The input tokens of the guests admitted right now; the UDP relay accepts datagrams only
     *  under these keys. */
    public List<String> liveInputTokens() {
        List<String> tokens = new ArrayList<>();
        for (AdmittedGuest g : admittedGuests.values()) tokens.add(g.inputToken);
        return tokens;
    }

    public List<GuestInfo> getAdmittedGuests() {
        List<GuestInfo> list = new ArrayList<>();
        for (AdmittedGuest g : admittedGuests.values()) {
            list.add(new GuestInfo(g.remoteAddress, g.deviceName, g.mode));
        }
        return list;
    }

    public void stopServer() {
        try {
            scheduler.shutdownNow();
            super.stop();
        } catch (Exception e) {
            Log.e(TAG, "Error stopping server", e);
        }
    }
}
