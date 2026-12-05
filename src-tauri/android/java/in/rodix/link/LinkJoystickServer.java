package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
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
 * Joystick host: admits controllers over a TLS WebSocket on JOYSTICK_PORT (1748). Controller
 * input itself arrives over the UDP relay on port 1717 (handled in LinkInputRelay) and is injected
 * through LinkUinputGamepad.
 */
public class LinkJoystickServer extends WebSocketServer {
    private static final String TAG = "LinkJoystickServer";
    private static final long GUEST_CONFIRM_TIMEOUT_MS = 60000;
    private static final int MAX_JOYSTICK_PADS = 4;

    public interface Listener {
        void onGuestPinPending(String connId, String pin, String remoteAddress, String deviceName);
        void onControllerJoined(String remoteAddress, String deviceName, int padIndex);
        void onControllerLeft(String remoteAddress);
        void onDriverStatusChanged(String status, String error);
        void onError(String message);
    }

    public static class ControllerInfo {
        public final String ip;
        public final String name;
        public final int padIndex;
        ControllerInfo(String ip, String name, int padIndex) {
            this.ip = ip;
            this.name = name;
            this.padIndex = padIndex;
        }
    }

    private static class PendingGuest {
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

    private static class AdmittedGuest {
        final WebSocket conn;
        final String remoteAddress;
        final String deviceName;
        final int padIndex;
        // Sent in the "admitted" message; the controller's UDP "js" lines must carry it.
        final String inputToken;
        AdmittedGuest(WebSocket conn, String remoteAddress, String deviceName, int padIndex, String inputToken) {
            this.conn = conn;
            this.remoteAddress = remoteAddress;
            this.deviceName = deviceName;
            this.padIndex = padIndex;
            this.inputToken = inputToken;
        }
    }

    private final Context context;
    private final Listener listener;
    private final ScheduledExecutorService scheduler = LinkExecutors.newScheduler("link-joystick-server-timer");

    private final Map<String, PendingGuest> pendingGuests = new ConcurrentHashMap<>();
    private final Map<String, AdmittedGuest> admittedGuests = new ConcurrentHashMap<>();
    private final Map<WebSocket, String> connIds = new ConcurrentHashMap<>();
    private final Map<String, SSLEngine> pendingEngines = new ConcurrentHashMap<>();

    private final boolean[] allocatedPads = new boolean[MAX_JOYSTICK_PADS];
    private final LinkUinputGamepad gamepadDriver;


    public LinkJoystickServer(Context context, int port, X509Certificate myCert, PrivateKey myKey, Listener listener) throws Exception {
        super(new InetSocketAddress(port));
        // Application context: this object outlives the activity in a static field (see its owner).
        this.context = context.getApplicationContext();
        this.listener = listener;

        SSLContext sslContext = LinkPinning.context(myCert, myKey, LinkPinning.presented());
        setWebSocketFactory(new LinkTlsWsFactory(sslContext, pendingEngines, false));
        setReuseAddr(true);
        // Each stick and button change is a tiny message; send it at once rather than batching it (Nagle).
        setTcpNoDelay(true);

        this.gamepadDriver = new LinkUinputGamepad(context, (status, error) -> {
            if (this.listener != null) this.listener.onDriverStatusChanged(status, error);
        });
        this.gamepadDriver.initialize();
    }

    private final Map<WebSocket, byte[]> peerKeysByConn = new ConcurrentHashMap<>();
    // The guest code of each connection's TLS session, exported once the handshake is done (see LinkGuestCode).
    private final Map<WebSocket, String> guestCodesByConn = new ConcurrentHashMap<>();
    // The one-time token from the QR a guest scanned, presented in the address it dialled (/?t=TOKEN).
    private final Map<WebSocket, String> guestTokens = new ConcurrentHashMap<>();

    @Override
    public void onOpen(WebSocket conn, ClientHandshake handshake) {
        String connId = UUID.randomUUID().toString();
        connIds.put(conn, connId);
        String presentedToken = LinkGuestAccess.tokenFromDescriptor(handshake.getResourceDescriptor());
        if (presentedToken != null) guestTokens.put(conn, presentedToken);

        // Matched only by this connection's own remote address: taking any other pending engine
        // could hand this connection another client's certificate and PIN.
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
        peerKeysByConn.remove(conn);
        guestCodesByConn.remove(conn);
        guestTokens.remove(conn);
        if (conn.getRemoteSocketAddress() != null) pendingEngines.remove(conn.getRemoteSocketAddress().toString());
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
                int padIndex = entry.getValue().padIndex;
                if (padIndex >= 0 && padIndex < MAX_JOYSTICK_PADS) {
                    synchronized (allocatedPads) {
                        allocatedPads[padIndex] = false;
                    }
                }
                admittedGuests.remove(ip);
                if (listener != null) listener.onControllerLeft(ip);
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
        Log.i(TAG, "LinkJoystickServer started on port " + getPort());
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
            conn.close(4001, "no client certificate presented");
            return;
        }

        String deviceName = msg.optString("deviceName", "Phone Controller");
        // A paired device's own "joystick" switch applies to it as a controller (core/joystick.rs).
        LinkTrustStore.TrustedDevice trusted = LinkTrustStore.getInstance(context).findByPublicKey(peerPublicKeyDer);
        if (trusted != null && !LinkDevicePermissions.check(context, trusted.deviceId, "joystick")) {
            LinkQuiet.close(conn, 4007, "not allowed");
            return;
        }
        if (trusted != null) pairedDeviceByAddress.put(remoteAddress, trusted.deviceId); else pairedDeviceByAddress.remove(remoteAddress);
        String pin = guestCodesByConn.get(conn);
        if (pin == null) {
            conn.close(4002, "invalid certificate");
            return;
        }

        // A guest that presents a QR token must hold the one this tool issued. One without is an ordinary
        // guest and is asked about via the PIN.
        LinkPairingWindow.Admission admission = LinkGuestAccess.admit(getPort(), guestTokens.remove(conn));
        if (LinkGuestAccess.refuses(admission)) {
            if (admission == LinkPairingWindow.Admission.CONFLICT) LinkGuestAccess.reportConflict(deviceName);
            LinkQuiet.close(conn, 4007, "refused");
            return;
        }
        // The guest scanned the QR and verified this device, so there is no code for the user to compare.
        final String shownPin = admission == LinkPairingWindow.Admission.QR ? "" : pin;

        final String finalIp = remoteAddress;
        ScheduledFuture<?> timeout = scheduler.schedule(() -> {
            pendingGuests.remove(connId);
            LinkQuiet.close(conn, 4006, "confirmation timed out");
        }, GUEST_CONFIRM_TIMEOUT_MS, TimeUnit.MILLISECONDS);

        pendingGuests.put(connId, new PendingGuest(conn, pin, timeout, finalIp, deviceName));

        try {
            JSONObject pinMsg = new JSONObject();
            pinMsg.put("type", "pin");
            pinMsg.put("code", pin);
            conn.send(pinMsg.toString());
        } catch (Exception ignored) {
            // The guest may already have disconnected; its pending entry times out.
        }

        if (listener != null) {
            listener.onGuestPinPending(connId, shownPin, finalIp, deviceName);
        }
    }

    public synchronized boolean acceptGuest(String connId) {
        PendingGuest pending = pendingGuests.remove(connId);
        if (pending == null) return false;
        if (pending.timeoutFuture != null) pending.timeoutFuture.cancel(false);

        int padIndex = -1;
        synchronized (allocatedPads) {
            for (int i = 0; i < MAX_JOYSTICK_PADS; i++) {
                if (!allocatedPads[i]) {
                    allocatedPads[i] = true;
                    padIndex = i;
                    break;
                }
            }
        }

        if (padIndex == -1) {
            LinkQuiet.close(pending.conn, 4008, "slots_full");
            return false;
        }

        String inputToken = LinkTransport.newInputToken();
        admittedGuests.put(pending.remoteAddress, new AdmittedGuest(pending.conn, pending.remoteAddress, pending.deviceName, padIndex, inputToken));

        try {
            JSONObject res = new JSONObject();
            res.put("type", "admitted");
            res.put("padIndex", padIndex);
            res.put("inputToken", inputToken);
            pending.conn.send(res.toString());
        } catch (Exception ignored) {
            // The guest may already have disconnected; onClose frees its pad.
        }

        if (listener != null) {
            listener.onControllerJoined(pending.remoteAddress, pending.deviceName, padIndex);
        }
        return true;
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

    public void kickController(String ip, String reason) {
        AdmittedGuest guest = admittedGuests.remove(ip);
        pairedDeviceByAddress.remove(ip);
        if (guest != null) {
            int pad = guest.padIndex;
            if (pad >= 0 && pad < MAX_JOYSTICK_PADS) {
                synchronized (allocatedPads) {
                    allocatedPads[pad] = false;
                }
            }
            LinkQuiet.bestEffort(() -> guest.conn.close(1000, reason != null ? reason : "removed by host"));
            if (listener != null) listener.onControllerLeft(ip);
        }
    }

    // The paired device a controller at this address is, when it is one; see handleJoinGuest.
    private final Map<String, String> pairedDeviceByAddress = new ConcurrentHashMap<>();

    private boolean pairedSwitchAllows(String ip) {
        String deviceId = pairedDeviceByAddress.get(ip);
        return deviceId == null || LinkDevicePermissions.check(context, deviceId, "joystick");
    }

    /** Unplugs the controller of a paired device whose "joystick" switch is now off. */
    public void revokeFor(String deviceId) {
        for (String ip : new ArrayList<>(admittedGuests.keySet())) {
            if (deviceId.equals(pairedDeviceByAddress.get(ip)) && !pairedSwitchAllows(ip)) kickController(ip, "not allowed");
        }
    }

    /** A UDP report counts only from an admitted controller's address carrying its token, and for a
     *  paired device only while its "joystick" switch is on. */
    public void handleUdpJoystickReport(String ip, String token, int lx, int ly, int rx, int ry, int lt, int rt, int buttons) {
        AdmittedGuest guest = admittedGuests.get(ip);
        if (guest == null || !guest.inputToken.equals(token) || !pairedSwitchAllows(ip)) return;
        gamepadDriver.reportState(guest.padIndex, lx, ly, rx, ry, lt, rt, buttons);
    }

    /** The input tokens of the controllers joined right now; the UDP relay accepts datagrams only
     *  under these keys. */
    public List<String> liveInputTokens() {
        List<String> tokens = new ArrayList<>();
        for (AdmittedGuest g : admittedGuests.values()) tokens.add(g.inputToken);
        return tokens;
    }

    public List<ControllerInfo> getConnectedControllers() {
        List<ControllerInfo> list = new ArrayList<>();
        for (AdmittedGuest g : admittedGuests.values()) {
            list.add(new ControllerInfo(g.remoteAddress, g.deviceName, g.padIndex));
        }
        return list;
    }

    public LinkUinputGamepad getGamepadDriver() {
        return gamepadDriver;
    }

    public void stopServer() {
        try {
            scheduler.shutdownNow();
            gamepadDriver.release();
            super.stop();
        } catch (Exception e) {
            Log.e(TAG, "Error stopping server", e);
        }
    }
}
