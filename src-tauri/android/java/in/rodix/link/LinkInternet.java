package in.rodix.link;

import in.rodix.link.net.LinkRendezvous;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.util.LinkQuiet;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONObject;
import org.webrtc.DataChannel;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.PeerConnection;
import org.webrtc.RtpReceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.ByteBuffer;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * "Connect over the internet", the Java counterpart of core/internet.rs and core/internet/tunnel.rs.
 * One WebSocket to the rendezvous service (cloud/rendezvous) introduces paired devices; a WebRTC data
 * channel then carries Link's ordinary TLS connection straight between them, handed over the loopback
 * interface: the dialling side has LinkDeviceManager dial a loopback port leading into the channel, the
 * answering side connects the channel to its own Link server. Pinning and every check stay as on the LAN,
 * and such a peer shows at 127.0.0.1 (isTunnelAddr). No relay: with no direct path it just fails.
 */
final class LinkInternet {
    private static final String TAG = "LinkInternet";
    /** Matches STUN in core/internet.rs. */
    static final String STUN = "stun:stun.cloudflare.com:3478";
    // Under the 100 s after which an idle connection through Cloudflare may be closed. The socket is
    // only open while a paired device is missing, so at home with everything connected nothing runs.
    private static final long PING_EVERY_S = 90;
    private static final long OFFLINE_BACKOFF_MS = 10 * 60_000;
    private static final long RETRY_MIN_MS = 5_000;
    private static final long RETRY_MAX_MS = 5 * 60_000;
    private static final long GATHER_TIMEOUT_MS = 4_000;
    private static final long OPEN_TIMEOUT_MS = 20_000;
    private static final long ANSWER_TIMEOUT_MS = 20_000;
    private static final int CHUNK = 16 * 1024;
    // Past this much queued in the channel, sending waits, so a big transfer does not fill memory.
    private static final long MAX_BUFFERED = 1024 * 1024;

    private final LinkCore core;
    private final X509Certificate myCert;
    private final PrivateKey myKey;
    private final Object lock = new Object();
    private Client client;
    private ScheduledFuture<?> retry;
    private ScheduledFuture<?> ping;
    private long retryMs = RETRY_MIN_MS;
    private final Map<String, AtomicReference<String>> waiting = new ConcurrentHashMap<>();
    private final Map<String, CountDownLatch> waitingLatch = new ConcurrentHashMap<>();
    private final Map<String, Long> offlineUntil = new ConcurrentHashMap<>();
    private final Set<String> dialing = Collections.synchronizedSet(new HashSet<>());

    LinkInternet(LinkCore core, X509Certificate myCert, PrivateKey myKey) {
        this.core = core;
        this.myCert = myCert;
        this.myKey = myKey;
    }

    /** The rendezvous service built in (LINK_RENDEZVOUS_URL at build time); empty when the build has none. */
    static String defaultServer() {
        return BuildConfig.RENDEZVOUS_URL == null ? "" : BuildConfig.RENDEZVOUS_URL.trim();
    }

    static boolean isTunnelAddr(String ip) {
        return LinkRendezvous.isTunnelAddr(ip);
    }

    private static String address(byte[] certDer) {
        return LinkRendezvous.address(certDer);
    }

    /** The service in use: the one the user chose (their own), else the built-in one. */
    private String server() {
        String chosen = core.settings != null ? core.settings.internetServer : "";
        if (chosen != null && !chosen.trim().isEmpty() && LinkRendezvous.validServer(chosen)) return chosen.trim();
        return defaultServer();
    }

    private boolean enabled() {
        return core.settings != null && core.settings.internetConnect && !server().isEmpty();
    }

    /** Whether every paired device is connected by some route; then nobody needs the service. */
    private boolean allPairedConnected() {
        if (core.deviceManager == null) return true;
        for (LinkTrustStore.TrustedDevice d : LinkTrustStore.getInstance(core.getContext()).list()) {
            if (!core.deviceManager.hasTrustedPeer(d.deviceId) && !LinkBlocklist.isBlocked(core.getContext(), d.deviceId)) return false;
        }
        return true;
    }

    /** A paired device disconnected: open the rendezvous connection again if it was closed. */
    void peerLost() {
        synchronized (lock) {
            if (client == null && retry == null && enabled()) connectLocked();
        }
    }

    /** The setting or the network changed: reconnect to the service (or stop) and redial. */
    void restart() {
        offlineUntil.clear();
        synchronized (lock) {
            retryMs = RETRY_MIN_MS;
            closeLocked();
            if (enabled() && !allPairedConnected()) connectLocked();
        }
    }

    void stop() {
        synchronized (lock) {
            closeLocked();
        }
    }

    private void closeLocked() {
        if (retry != null) retry.cancel(false);
        if (ping != null) ping.cancel(false);
        retry = null;
        ping = null;
        Client old = client;
        client = null;
        if (old != null) LinkQuiet.bestEffort(old::close);
    }

    private void connectLocked() {
        try {
            String me = address(myCert.getEncoded());
            String base = server().replaceAll("/+$", "");
            client = new Client(new URI(base + "/v1/ws?address=" + me));
            client.setConnectionLostTimeout(0);
            client.connect();
        } catch (Exception e) {
            android.util.Log.w(TAG, "Could not reach the rendezvous service: " + e);
            scheduleRetryLocked();
        }
    }

    private void scheduleRetryLocked() {
        if (!enabled() || retry != null) return;
        long wait = retryMs;
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
        retry = LinkExecutors.timer().schedule(() -> {
            synchronized (lock) {
                retry = null;
                if (client == null && enabled() && !allPairedConnected()) connectLocked();
            }
        }, wait, TimeUnit.MILLISECONDS);
    }

    private final class Client extends WebSocketClient {
        Client(URI uri) {
            super(uri);
        }

        @Override
        public void onOpen(ServerHandshake handshake) {}

        @Override
        public void onMessage(String text) {
            LinkExecutors.run(() -> onServiceMessage(this, text));
        }

        @Override
        public void onClose(int code, String reason, boolean remote) {
            android.util.Log.i(TAG, "Rendezvous connection ended: " + reason);
            synchronized (lock) {
                if (client != this) return;
                client = null;
                if (ping != null) ping.cancel(false);
                ping = null;
                scheduleRetryLocked();
            }
        }

        @Override
        public void onError(Exception e) {
            android.util.Log.d(TAG, "Rendezvous connection error: " + e);
        }
    }

    private boolean send(String to, JSONObject data) {
        Client c;
        synchronized (lock) {
            c = client;
        }
        if (c == null || !c.isOpen()) return false;
        try {
            c.send(new JSONObject().put("t", "signal").put("to", to).put("data", data).toString());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void onServiceMessage(Client from, String text) {
        try {
            JSONObject msg = new JSONObject(text);
            switch (msg.optString("t")) {
                case "challenge": {
                    Signature signer = Signature.getInstance("SHA256withRSA");
                    signer.initSign(myKey);
                    signer.update(LinkRendezvous.signedBytes(msg.getString("nonce")));
                    from.send(new JSONObject()
                            .put("t", "hello")
                            .put("cert", android.util.Base64.encodeToString(myCert.getEncoded(), android.util.Base64.NO_WRAP))
                            .put("sig", android.util.Base64.encodeToString(signer.sign(), android.util.Base64.NO_WRAP))
                            .toString());
                    break;
                }
                case "ready":
                    android.util.Log.i(TAG, "Connected to the rendezvous service");
                    synchronized (lock) {
                        retryMs = RETRY_MIN_MS;
                        if (ping != null) ping.cancel(false);
                        // Keeps the socket open; a device that dropped since is asked again here.
                        ping = LinkExecutors.timer().scheduleWithFixedDelay(() -> {
                            // Everyone reconnected (at home, say): close until a device goes missing again.
                            if (allPairedConnected()) {
                                synchronized (lock) {
                                    if (client == from) closeLocked();
                                }
                                return;
                            }
                            if (from.isOpen()) LinkQuiet.bestEffort(() -> from.send("ping"));
                            dialMissing();
                        }, PING_EVERY_S, PING_EVERY_S, TimeUnit.SECONDS);
                    }
                    dialMissing();
                    break;
                case "signal":
                    onSignal(msg.getString("from"), msg.getJSONObject("data"));
                    break;
                case "offline":
                    offlineUntil.put(msg.getString("to"), System.currentTimeMillis() + OFFLINE_BACKOFF_MS);
                    break;
                default:
                    break;
            }
        } catch (Exception e) {
            android.util.Log.w(TAG, "Bad message from the rendezvous service: " + e);
        }
    }

    private LinkTrustStore.TrustedDevice pairedDeviceAt(String addr) {
        LinkTrustStore store = LinkTrustStore.getInstance(core.getContext());
        for (LinkTrustStore.TrustedDevice d : store.list()) {
            if (d.certDer != null && address(d.certDer).equals(addr)) return d;
        }
        return null;
    }

    private void onSignal(String from, JSONObject data) {
        LinkRendezvous.Signal signal = LinkRendezvous.parseSignal(data);
        if (signal == null) return;
        String session = signal.session;
        String sdp = signal.sdp;
        switch (signal.offer ? "offer" : "answer") {
            case "offer": {
                LinkTrustStore.TrustedDevice device = pairedDeviceAt(from);
                if (device == null || LinkBlocklist.isBlocked(core.getContext(), device.deviceId)) {
                    android.util.Log.i(TAG, "Ignored an internet connection offer from a device that is not paired");
                    return;
                }
                if (core.deviceManager == null || core.deviceManager.hasTrustedPeer(device.deviceId)) return;
                LinkExecutors.run(() -> answer(from, device.deviceId, session, sdp));
                break;
            }
            case "answer": {
                AtomicReference<String> slot = waiting.get(session);
                CountDownLatch latch = waitingLatch.get(session);
                if (slot != null && latch != null) {
                    slot.set(sdp);
                    latch.countDown();
                }
                break;
            }
            default:
                break;
        }
    }

    /** Offers a tunnel to each paired device that is not connected by any route. */
    private void dialMissing() {
        if (!enabled() || core.deviceManager == null) return;
        long now = System.currentTimeMillis();
        for (LinkTrustStore.TrustedDevice d : LinkTrustStore.getInstance(core.getContext()).list()) {
            if (d.certDer == null || core.deviceManager.hasTrustedPeer(d.deviceId)) continue;
            if (LinkBlocklist.isBlocked(core.getContext(), d.deviceId)) continue;
            String addr = address(d.certDer);
            Long until = offlineUntil.get(addr);
            if (until != null && now < until) continue;
            if (!dialing.add(addr)) continue;
            LinkExecutors.run(() -> {
                try {
                    dial(addr, d.deviceId);
                } catch (Exception e) {
                    android.util.Log.i(TAG, "Internet connection to " + d.deviceId + " failed: " + e.getMessage());
                } finally {
                    dialing.remove(addr);
                }
            });
        }
    }

    // ---- WebRTC ----

    /** One peer connection and what its observer has seen. */
    private static final class Rtc implements PeerConnection.Observer {
        final CountDownLatch gathered = new CountDownLatch(1);
        final AtomicReference<DataChannel> channel = new AtomicReference<>();
        final CountDownLatch channelArrived = new CountDownLatch(1);
        PeerConnection pc;

        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.countDown();
        }
        @Override public void onDataChannel(DataChannel dc) {
            channel.set(dc);
            channelArrived.countDown();
        }
        @Override public void onSignalingChange(PeerConnection.SignalingState state) {}
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) {}
        @Override public void onIceConnectionReceivingChange(boolean receiving) {}
        @Override public void onIceCandidate(IceCandidate candidate) {}
        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) {}
        @Override public void onAddStream(MediaStream stream) {}
        @Override public void onRemoveStream(MediaStream stream) {}
        @Override public void onRenegotiationNeeded() {}
        @Override public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) {}
    }

    private Rtc newPeer() throws Exception {
        PeerConnection.RTCConfiguration config = new PeerConnection.RTCConfiguration(
                Collections.singletonList(PeerConnection.IceServer.builder(STUN).createIceServer()));
        config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        Rtc rtc = new Rtc();
        rtc.pc = LinkRemoteControlServer.sharedFactory(core.getContext()).createPeerConnection(config, rtc);
        if (rtc.pc == null) throw new IllegalStateException("could not create a peer connection");
        return rtc;
    }

    /** Runs one SDP step (create or set) and waits for it. */
    private static SessionDescription sdpStep(java.util.function.Consumer<SdpObserver> step) throws Exception {
        AtomicReference<SessionDescription> out = new AtomicReference<>();
        AtomicReference<String> error = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        step.accept(new SdpObserver() {
            @Override public void onCreateSuccess(SessionDescription desc) { out.set(desc); done.countDown(); }
            @Override public void onSetSuccess() { done.countDown(); }
            @Override public void onCreateFailure(String e) { error.set(e); done.countDown(); }
            @Override public void onSetFailure(String e) { error.set(e); done.countDown(); }
        });
        if (!done.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("WebRTC did not answer");
        if (error.get() != null) throw new IllegalStateException(error.get());
        return out.get();
    }

    /** Our local description once every candidate is in it (no trickle: one message each way). */
    private static String gatheredSdp(Rtc rtc) throws Exception {
        rtc.gathered.await(GATHER_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        SessionDescription local = rtc.pc.getLocalDescription();
        if (local == null) throw new IllegalStateException("no local description");
        return local.description;
    }

    private void dial(String to, String deviceId) throws Exception {
        Rtc rtc = newPeer();
        try {
            DataChannel channel = rtc.pc.createDataChannel("link", new DataChannel.Init());
            Pump pump = new Pump(channel);
            SessionDescription offer = sdpStep(o -> rtc.pc.createOffer(o, new MediaConstraints()));
            sdpStep(o -> rtc.pc.setLocalDescription(o, offer));
            String sdp = gatheredSdp(rtc);

            String session = java.util.UUID.randomUUID().toString().replace("-", "");
            AtomicReference<String> slot = new AtomicReference<>();
            CountDownLatch latch = new CountDownLatch(1);
            waiting.put(session, slot);
            waitingLatch.put(session, latch);
            String answer;
            try {
                boolean sent = send(to, new JSONObject().put("kind", "offer").put("session", session).put("sdp", sdp));
                answer = sent && latch.await(ANSWER_TIMEOUT_MS, TimeUnit.MILLISECONDS) ? slot.get() : null;
            } finally {
                waiting.remove(session);
                waitingLatch.remove(session);
            }
            if (answer == null) throw new IllegalStateException("no answer");
            sdpStep(o -> rtc.pc.setRemoteDescription(o, new SessionDescription(SessionDescription.Type.ANSWER, answer)));
            pump.awaitOpen();

            // LinkDeviceManager dials a loopback port that leads into the channel, pinned to this device.
            try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
                listener.setSoTimeout(5_000);
                AtomicReference<Exception> dialError = new AtomicReference<>();
                CountDownLatch dialed = new CountDownLatch(1);
                int port = listener.getLocalPort();
                LinkExecutors.run(() -> {
                    try {
                        core.deviceManager.connectTo("127.0.0.1", port, deviceId);
                    } catch (Exception e) {
                        dialError.set(e);
                    } finally {
                        dialed.countDown();
                    }
                });
                Socket socket = listener.accept();
                pump.attach(socket);
                dialed.await(OPEN_TIMEOUT_MS, TimeUnit.MILLISECONDS);
                if (dialError.get() != null) throw dialError.get();
            }
            android.util.Log.i(TAG, "Direct connection to " + deviceId + " open");
            pump.run();
        } finally {
            rtc.pc.dispose();
        }
    }

    private void answer(String from, String deviceId, String session, String offer) {
        Rtc rtc = null;
        try {
            rtc = newPeer();
            Rtc r = rtc;
            sdpStep(o -> r.pc.setRemoteDescription(o, new SessionDescription(SessionDescription.Type.OFFER, offer)));
            SessionDescription answer = sdpStep(o -> r.pc.createAnswer(o, new MediaConstraints()));
            sdpStep(o -> r.pc.setLocalDescription(o, answer));
            String sdp = gatheredSdp(rtc);
            if (!send(from, new JSONObject().put("kind", "answer").put("session", session).put("sdp", sdp))) {
                throw new IllegalStateException("not connected to the rendezvous service");
            }
            if (!rtc.channelArrived.await(OPEN_TIMEOUT_MS, TimeUnit.MILLISECONDS)) throw new IllegalStateException("no direct path to the device");
            Pump pump = new Pump(rtc.channel.get());
            pump.awaitOpen();
            pump.attach(new Socket(InetAddress.getByName("127.0.0.1"), LinkTransport.LINK_PORT));
            android.util.Log.i(TAG, "Direct connection from " + deviceId + " open");
            pump.run();
        } catch (Exception e) {
            android.util.Log.i(TAG, "Could not answer " + deviceId + ": " + e.getMessage());
        } finally {
            if (rtc != null) rtc.pc.dispose();
        }
    }

    /** Copies bytes both ways between a loopback socket and the channel until either side ends. */
    private static final class Pump implements DataChannel.Observer {
        private final DataChannel channel;
        private final CountDownLatch opened = new CountDownLatch(1);
        private final CountDownLatch closed = new CountDownLatch(1);
        private final Object drained = new Object();
        private volatile Socket socket;
        private volatile OutputStream out;
        // Messages that arrive before the socket is attached.
        private final java.util.ArrayDeque<byte[]> early = new java.util.ArrayDeque<>();

        Pump(DataChannel channel) {
            this.channel = channel;
            channel.registerObserver(this);
            if (channel.state() == DataChannel.State.OPEN) opened.countDown();
        }

        void awaitOpen() throws Exception {
            if (!opened.await(OPEN_TIMEOUT_MS, TimeUnit.MILLISECONDS)) throw new IllegalStateException("no direct path to the device");
            if (closed.getCount() == 0) throw new IllegalStateException("the channel closed before it opened");
        }

        void attach(Socket s) throws Exception {
            s.setTcpNoDelay(true);
            synchronized (early) {
                socket = s;
                out = s.getOutputStream();
                while (!early.isEmpty()) out.write(early.poll());
            }
        }

        /** Sends what the socket gives until it or the channel ends; blocks the calling thread. */
        void run() {
            try {
                InputStream in = socket.getInputStream();
                byte[] buf = new byte[CHUNK];
                int n;
                while (closed.getCount() > 0 && (n = in.read(buf)) > 0) {
                    synchronized (drained) {
                        while (channel.bufferedAmount() > MAX_BUFFERED && closed.getCount() > 0) drained.wait(1_000);
                    }
                    if (!channel.send(new DataChannel.Buffer(ByteBuffer.wrap(buf.clone(), 0, n), true))) break;
                }
            } catch (Exception e) {
                android.util.Log.d(TAG, "Tunnel ended: " + e);
            } finally {
                LinkQuiet.close(socket);
                LinkQuiet.bestEffort(channel::close);
                channel.unregisterObserver();
                channel.dispose();
            }
        }

        @Override public void onBufferedAmountChange(long previous) {
            synchronized (drained) {
                drained.notifyAll();
            }
        }

        @Override public void onStateChange() {
            DataChannel.State state = channel.state();
            if (state == DataChannel.State.OPEN) opened.countDown();
            if (state == DataChannel.State.CLOSED) {
                closed.countDown();
                opened.countDown();
                LinkQuiet.close(socket);
                synchronized (drained) {
                    drained.notifyAll();
                }
            }
        }

        @Override public void onMessage(DataChannel.Buffer buffer) {
            byte[] bytes = new byte[buffer.data.remaining()];
            buffer.data.get(bytes);
            try {
                synchronized (early) {
                    if (out == null) {
                        early.add(bytes);
                        return;
                    }
                    out.write(bytes);
                }
            } catch (Exception e) {
                LinkQuiet.close(socket);
            }
        }
    }
}
