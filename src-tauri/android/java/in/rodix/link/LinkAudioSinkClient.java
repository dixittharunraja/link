package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.crypto.LinkGuestCode;
import in.rodix.link.audio.LinkAudioMath;

// Audio Relay listener. Implements the protocol described in the header of desktop's
// core/audio_sink.rs: JSON control messages (join/admit/format/mute/end) over a TLS WebSocket,
// audio over a separate UDP channel to avoid TCP head-of-line blocking. Independent of
// LinkDeviceManager/LinkTrustStore, so an admitted listener never becomes a paired device.
//
// The "admitted" message carries a connId and a per-session AES-256-GCM key.
// LinkAudioSinkReceiver opens the UDP socket and sends one "hello" datagram (the connId) so the
// host learns this device's address and port; its receive thread then authenticates and decrypts
// each frame before LinkAudioSinkPlayback plays it. This class keeps the control socket.

import android.content.Context;
import android.util.Log;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONObject;

import java.net.URI;
import java.nio.ByteBuffer;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;


public class LinkAudioSinkClient {
    private static final String TAG = "LinkAudioSinkClient";

    public interface Listener {
        // Guest joins only: the verification PIN, computed locally from both TLS certificates or,
        // if that fails, as reported by the host.
        void onPinComputed(String pin);
        void onAdmitted(String hostName);
        void onFormat(int sampleRate, int channels, int bitsPerSample, boolean isFloat);
        void onHostMuted(boolean muted);
        void onEnded();
        void onClosed(String reason);
        void onError(String message);
        /** Playback telemetry, about once a second while listening.
         *  latencyMs  = smoothed capture-to-arrival offset, corrected by the probed clock offset
         *               when clockSynced is true; otherwise it includes the two clocks' skew.
         *  bufferMs   = current usable AudioTrack buffer depth.
         *  underruns  = cumulative AudioTrack underruns (buffer too shallow).
         *  dropped    = chunks discarded because the playback queue was full (writer too slow).
         *               Reported separately from underruns because the fixes are opposite. */
        void onStats(long latencyMs, int bufferMs, int underruns, int dropped, boolean clockSynced);
    }

    private final Context context;
    private final Listener listener;
    private WebSocketClient client;
    private boolean isFloatFormat;

    private String hostAddress;
    // The UDP port is controlPort + 1 (see LinkAudioSinkReceiver.start). Audio Relay and Walkie
    // Talkie's listening leg share this class on different port pairs, so it is never hardcoded.
    private int controlPort;
    private volatile boolean resolved = false;
    // Set for good by disconnect(). A dial still in flight then must not join when it opens: it would start
    // playing on a connection the app has already replaced, with nothing left to stop it.
    private volatile boolean disconnected = false;
    private final java.util.List<WebSocketClient> pendingClients = new java.util.concurrent.CopyOnWriteArrayList<>();

    // --- Clock offset (NTP-style) ---
    // Frames carry the host's wall-clock capture time, so arrival - capture includes the
    // difference between the two clocks, which can exceed the latency itself. Probes over the
    // control socket estimate it: this device sends t1, the host replies with t2, the reply
    // arrives at t3 (see LinkAudioMath.ClockOffset).
    private static final int CLOCK_PROBES = 5;
    private static final long CLOCK_PROBE_SPACING_MS = 200;
    private final LinkAudioMath.ClockOffset clock = new LinkAudioMath.ClockOffset();

    private final LinkAudioSinkPlayback playback;
    private final LinkAudioSinkReceiver receiver;

    // High-performance Wi-Fi lock and partial wake lock, held for the whole listen session (same
    // pattern as LinkFsServer). Without them, aggressive OEM power management can suspend the
    // Wi-Fi radio or reclaim the process while background audio is the only activity.
    // Registered with LinkSessions while playing, which holds the app's one low-latency Wi-Fi lock.
    private static final String SESSION_KEY = "audio-relay-listen";
    private boolean sessionOpen;
    private android.os.PowerManager.WakeLock wakeLock;

    public LinkAudioSinkClient(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        this.playback = new LinkAudioSinkPlayback(this.context, listener);
        this.receiver = new LinkAudioSinkReceiver(listener, playback, clock, this::startClockSync);
    }

    // No wake-lock timeout: playback lasts as long as the user listens (often hours with the screen
    // off) and releaseLocks() runs on every stop path; a timeout would cut the audio mid-session.
    @android.annotation.SuppressLint("WakelockTimeout")
    private void acquireLocks() {
        try {
            if (!sessionOpen) {
                sessionOpen = true;
                LinkSessions.begin(SESSION_KEY, LinkSessions.Kind.AUDIO);
            }
            android.os.PowerManager pm = (android.os.PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "Link:audiosink-cpu");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to acquire Wi-Fi/wake locks — playback will still work, just without power-save suppression", e);
        }
    }

    private void releaseLocks() {
        if (sessionOpen) {
            sessionOpen = false;
            LinkSessions.end(SESSION_KEY, LinkSessions.Kind.AUDIO);
        }
        LinkQuiet.release(wakeLock);
        wakeLock = null;
    }

    private String localDeviceName = "Guest";
    private boolean pinComputedLocally = false;

    // A scanned QR already verified the host, so there is no code to compare: the screen shows none.
    private void reportPin(LinkGuestAccess.Scan scan, X509Certificate myCert) {
        if (scan != null) {
            pinComputedLocally = true;
            listener.onPinComputed("");
            return;
        }
        computeAndReportPin(myCert);
    }

    private void computeAndReportPin(X509Certificate myCert) {
        try {
            java.net.Socket socket = client.getSocket();
            if (socket instanceof javax.net.ssl.SSLSocket) {
                java.security.cert.X509Certificate leaf = LinkPinning.peerLeafOrNull(socket);
                if (leaf != null) {
                    // From this TLS session (see LinkGuestCode). The handshake is done, so the export cannot fail; were it
                    // to, show a code that matches nothing rather than fall back to the one the host sends.
                    String pin = LinkGuestCode.of((javax.net.ssl.SSLSocket) socket);
                    if (pin == null) pin = "--------";
                    pinComputedLocally = true;
                    listener.onPinComputed(pin);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not work out the code from this connection; the screen shows a code that matches nothing", e);
        }
    }

    public void connect(final String host, final int port, final X509Certificate myCert, final PrivateKey myKey, final String token, String localDeviceName) {
        this.localDeviceName = localDeviceName != null ? localDeviceName : "Guest";
        Log.i(TAG, "connect() to " + host + ":" + port + " mode=" + (token != null ? "paired-token" : "guest-pin"));

        String[] hosts = host.split(",");
        for (int i = 0; i < hosts.length; i++) {
            hosts[i] = hosts[i].trim();
        }

        if (hosts.length <= 1) {
            connectSingle(host, port, myCert, myKey, token);
            return;
        }

        resolved = false;
        pendingClients.clear();
        acquireLocks();

        try {
            for (final String singleHost : hosts) {
                LinkExecutors.startLoop("link-audiosinkclient", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            final LinkGuestAccess.Scan scan = LinkGuestAccess.takeScan(singleHost);
                            URI uri = new URI(LinkGuestAccess.address(singleHost, port, scan));
                            final WebSocketClient ws = new WebSocketClient(uri) {
                                @Override
                                public void onOpen(ServerHandshake handshakedata) {
                                    if (!claimOnOpen(this, singleHost, port)) return;

                                    Log.i(TAG, "onOpen (" + singleHost + ") — TLS handshake complete, sending join message");
                                    if (token != null) {
                                        sendJoin("join-token", "token", token);
                                    } else {
                                        pinComputedLocally = false;
                                        reportPin(scan, myCert);
                                        sendJoin("join-guest", null, null);
                                    }
                                }

                                @Override
                                public void onMessage(String message) {
                                    if (client == this) {
                                        handleControlMessage(message);
                                    }
                                }

                                @Override
                                public void onMessage(ByteBuffer bytes) {
                                    Log.w(TAG, "Unexpected binary WebSocket message (" + bytes.remaining() + " bytes) — ignoring");
                                }

                                @Override
                                public void onClose(int code, String reason, boolean remote) {
                                    if (client == this) {
                                        Log.i(TAG, "onClose code=" + code + " reason=" + reason + " remote=" + remote);
                                        playback.stop();
                                        receiver.stop();
                                        releaseLocks();
                                        listener.onClosed(reason != null && !reason.isEmpty() ? reason : ("code " + code));
                                    }
                                }

                                @Override
                                public void onError(Exception ex) {
                                    if (client == this) {
                                        Log.e(TAG, "onError", ex);
                                        receiver.stop();
                                        releaseLocks();
                                        listener.onError(LinkGuestAccess.errorText(ex));
                                    } else if (!resolved) {
                                        Log.w(TAG, "Failed connection attempt to " + singleHost + ": " + ex.getMessage());
                                        pendingClients.remove(this);
                                        if (pendingClients.isEmpty()) {
                                            releaseLocks();
                                            listener.onError("All connection attempts failed. Last error: " + ex.getMessage());
                                        }
                                    }
                                }
                            };
                            ws.setTcpNoDelay(true); // small, frequent messages: no batching (Nagle)
                            ws.setSocketFactory(LinkGuestAccess.socketFactory(myCert, myKey, scan));
                            pendingClients.add(ws);
                            ws.connect();
                        } catch (Exception e) {
                            Log.w(TAG, "Failed to connect to " + singleHost, e);
                        }
                    }
                });
            }
        } catch (Exception e) {
            releaseLocks();
            listener.onError("Failed to initialize parallel connect: " + e.getMessage());
        }
    }

    /**
     * A dial to one of the host's addresses opened. The first one wins and the other dials are closed; one that
     * opens after another won, or after disconnect(), closes itself and must not join (it would play on a
     * connection nothing tracks any more). Returns whether this one may go on and join.
     */
    synchronized boolean claimOnOpen(WebSocketClient ws, String host, int port) {
        if (resolved || disconnected) {
            LinkQuiet.bestEffort(ws::close);
            return false;
        }
        resolved = true;
        client = ws;
        hostAddress = host;
        controlPort = port;
        for (WebSocketClient c : pendingClients) {
            if (c != ws) {
                LinkQuiet.bestEffort(c::close);
            }
        }
        pendingClients.clear();
        return true;
    }

    /** Test seam: registers a dial as in flight, as connect() does for each address. */
    void addPendingForTest(WebSocketClient ws) {
        pendingClients.add(ws);
    }

    private void connectSingle(String host, int port, X509Certificate myCert, PrivateKey myKey, final String token) {
        this.hostAddress = host;
        this.controlPort = port;
        try {
            final LinkGuestAccess.Scan scan = LinkGuestAccess.takeScan(host);
            URI uri = new URI(LinkGuestAccess.address(host, port, scan));
            acquireLocks();

            client = new WebSocketClient(uri) {
                @Override
                public void onOpen(ServerHandshake handshakedata) {
                    if (disconnected) {
                        LinkQuiet.bestEffort(() -> close());
                        return;
                    }
                    Log.i(TAG, "onOpen — TLS handshake complete, sending join message");
                    if (token != null) {
                        sendJoin("join-token", "token", token);
                    } else {
                        pinComputedLocally = false;
                        reportPin(scan, myCert);
                        sendJoin("join-guest", null, null);
                    }
                }

                @Override
                public void onMessage(String message) {
                    handleControlMessage(message);
                }

                @Override
                public void onMessage(ByteBuffer bytes) {
                    // Audio arrives over UDP, so nothing legitimate is binary here. Kept because
                    // some versions of the WebSocket library declare this method abstract.
                    Log.w(TAG, "Unexpected binary WebSocket message (" + bytes.remaining() + " bytes) — ignoring");
                }

                @Override
                public void onClose(int code, String reason, boolean remote) {
                    Log.i(TAG, "onClose code=" + code + " reason=" + reason + " remote=" + remote);
                    playback.stop();
                    receiver.stop();
                    releaseLocks();
                    listener.onClosed(reason != null && !reason.isEmpty() ? reason : ("code " + code));
                }

                @Override
                public void onError(Exception ex) {
                    Log.e(TAG, "onError", ex);
                    // Some failure paths fire onError without onClose; both cleanup calls are
                    // no-ops if already torn down.
                    receiver.stop();
                    releaseLocks();
                    listener.onError(LinkGuestAccess.errorText(ex));
                }
            };
            // With this library, setSocketFactory is what makes the connection wss://. Same
            // self-signed trust model as the rest of the app (LinkPinning).
            client.setTcpNoDelay(true); // small, frequent messages: no batching (Nagle)
            client.setSocketFactory(LinkGuestAccess.socketFactory(myCert, myKey, scan));
            client.connect();
        } catch (Exception e) {
            releaseLocks();
            listener.onError("Failed to connect: " + e.getMessage());
        }
    }

    // Local mute for this listener only (the host's mute silences every listener). Used by the
    // session notification's Mute button; lastVolume lets unmute restore the previous volume.
    private volatile boolean locallyMuted = false;
    private volatile float lastVolume = 1f;

    /** Playback is native (AudioTrack) rather than in the WebView, to avoid base64-encoding every
     *  chunk across the plugin bridge, so the UI volume slider calls this through LinkAudioSessions. */
    public void setVolume(float volume) {
        lastVolume = volume;
        locallyMuted = false;
        playback.applyVolume(volume);
    }

    public void toggleLocalMute() {
        locallyMuted = !locallyMuted;
        playback.applyVolume(locallyMuted ? 0f : lastVolume);
    }

    public boolean isLocallyMuted() {
        return locallyMuted;
    }

    public void disconnect() {
        synchronized (this) {
            disconnected = true;
        }
        playback.stop();
        receiver.stop();
        releaseLocks();
        if (client != null) {
            WebSocketClient c = client;
            LinkQuiet.bestEffort(c::close);
            client = null;
        }
        // Dials to the other addresses that have not opened yet: closed too, so none can join later.
        for (WebSocketClient c : pendingClients) {
            LinkQuiet.bestEffort(c::close);
        }
        pendingClients.clear();
    }

    /** Whether disconnect() was called; a disconnected client never plays or reports again. */
    public boolean isDisconnected() {
        return disconnected;
    }

    private void sendJoin(String type, String extraKey, String extraValue) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", type);
            if (extraKey != null) obj.put(extraKey, extraValue);
            if ("join-guest".equals(type)) {
                obj.put("deviceName", localDeviceName);
            }
            Log.i(TAG, "sending join message: " + type);
            client.send(obj.toString());
        } catch (Exception e) {
            Log.e(TAG, "Failed to send join message", e);
        }
    }

    void handleControlMessage(String message) {
        try {
            JSONObject obj = new JSONObject(message);
            String type = obj.optString("type");
            if (disconnected) return;
            Log.i(TAG, "control message: " + type);
            if ("clock-pong".equals(type)) {
                handleClockPong(obj.optLong("t1", 0), obj.optLong("t2", 0));
            } else if ("admitted".equals(type)) {
                String hostName = obj.optString("hostName", "");
                receiver.start(hostAddress, controlPort, obj.optString("connId", null), obj.optString("udpKey", null));
                listener.onAdmitted(hostName);
                startClockSync();
            } else if ("format".equals(type)) {
                int sampleRate = obj.getInt("sampleRate");
                int channels = obj.getInt("channels");
                int bitsPerSample = obj.getInt("bitsPerSample");
                playback.setFormat(sampleRate, channels, bitsPerSample);
                isFloatFormat = obj.getBoolean("isFloat");
                Log.i(TAG, "format: " + sampleRate + "Hz " + channels + "ch");
                receiver.resetDecoder(sampleRate, channels);
                playback.start();
                listener.onFormat(sampleRate, channels, bitsPerSample, isFloatFormat);
            } else if ("hostMuted".equals(type)) {
                listener.onHostMuted(obj.optBoolean("muted", false));
            } else if ("ended".equals(type)) {
                // The host stopped: stop playing and let go of the connection before telling the UI, so
                // the screen and the sound can never disagree.
                listener.onEnded();
                disconnect();
            } else if ("pin".equals(type) && !pinComputedLocally) {
                // A code the host sends cannot prove there is nobody in between (a relay would send a matching one),
                // so it is never shown; only one derived from this TLS session is (LinkGuestCode).
                listener.onPinComputed("--------");
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to parse control message", e);
        }
    }

    /** Sends a short burst of clock probes. They are spaced out so they do not queue behind each
     *  other, which would defeat keeping the fastest one. */
    private void startClockSync() {
        android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
        for (int i = 0; i < CLOCK_PROBES; i++) {
            final int index = i;
            handler.postDelayed(() -> {
                try {
                    org.java_websocket.client.WebSocketClient c = client;
                    if (c == null || !c.isOpen()) {
                        Log.w(TAG, "clock probe " + index + " skipped — control socket not open");
                        return;
                    }
                    JSONObject ping = new JSONObject();
                    ping.put("type", "clock-ping");
                    ping.put("t1", System.currentTimeMillis());
                    c.send(ping.toString());
                    Log.i(TAG, "clock probe " + index + " sent");
                } catch (Exception e) {
                    Log.w(TAG, "clock probe " + index + " failed: " + e.getMessage());
                }
            }, index * CLOCK_PROBE_SPACING_MS);
        }

        // Every probe lost (the host always answers clock-ping): latency stays uncorrected.
        handler.postDelayed(() -> {
            if (!clock.known()) {
                Log.w(TAG, "No clock-pong after " + CLOCK_PROBES + " probes. Reporting UNCORRECTED latency.");
            }
        }, CLOCK_PROBES * CLOCK_PROBE_SPACING_MS + 2000);
    }

    private void handleClockPong(long t1, long t2) {
        long rtt = clock.onPong(t1, t2, System.currentTimeMillis());
        if (rtt >= 0) {
            Log.i(TAG, "Clock offset " + clock.offsetMs() + " ms (rtt " + rtt + " ms)");
        }
    }
}
