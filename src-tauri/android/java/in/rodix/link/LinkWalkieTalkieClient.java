package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkExecutors;
import in.rodix.link.crypto.LinkGuestCode;

// Walkie Talkie guest signaling client. Joins with the guest PIN flow (computing the PIN from the TLS
// session, see LinkGuestCode). Once admitted it only
// exchanges the opaque {type, body} signaling messages that paired devices send over the main
// connection; the audio itself is WebRTC.

import android.util.Log;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONObject;

import java.net.Socket;
import java.net.URI;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;

import javax.net.ssl.SSLSocket;

public class LinkWalkieTalkieClient {
    private static final String TAG = "LinkWalkieTalkieClient";

    public interface Listener {
        void onPinComputed(String pin);
        void onAdmitted();
        void onSignal(String type, String bodyJson);
        /** reason is "removed by host" when the coordinator kicked this device (it uses the same
         *  normal-closure code as a session end), otherwise null. */
        void onEnded(String reason);
        void onClosed(String reason);
        void onError(String message);
    }

    private final Listener listener;
    private WebSocketClient client;
    private boolean pinComputedLocally = false;
    // Sent in join-guest so the coordinator's participant list shows this device's name.
    private String localDeviceName = "Guest";

    public LinkWalkieTalkieClient(Listener listener) {
        this.listener = listener;
    }

    // How long to wait for any address to answer before giving up.
    private static final long CONNECT_TIMEOUT_MS = 15000;

    // A connect() call is one "attempt"; a newer call or disconnect() makes the older one stale.
    private final java.util.concurrent.atomic.AtomicInteger generation = new java.util.concurrent.atomic.AtomicInteger();
    private volatile boolean resolved = false;
    private final java.util.List<WebSocketClient> pendingClients = new java.util.concurrent.CopyOnWriteArrayList<>();

    /**
     * `host` is one address or several separated by commas: a host lists every address it has (Wi-Fi,
     * VPN, virtual adapters) and only some are reachable from here. All are tried together and the
     * first to answer is kept.
     */
    public void connect(final String host, final int port, final X509Certificate myCert, final PrivateKey myKey, String deviceName) {
        this.localDeviceName = deviceName != null ? deviceName : "Guest";
        final int attempt = generation.incrementAndGet();
        resolved = false;
        closePending(null);

        final java.util.List<String> hosts = new java.util.ArrayList<>();
        for (String h : host.split(",")) {
            String trimmed = h.trim();
            if (!trimmed.isEmpty()) hosts.add(trimmed);
        }
        if (hosts.isEmpty()) {
            listener.onError("No address to connect to");
            return;
        }

        final java.util.concurrent.atomic.AtomicInteger remaining = new java.util.concurrent.atomic.AtomicInteger(hosts.size());

        for (final String singleHost : hosts) {
            LinkExecutors.startLoop("link-walkietalkieclient", new Runnable() {
                @Override
                public void run() {
                    try {
                        final LinkGuestAccess.Scan scan = LinkGuestAccess.takeScan(singleHost);
                        URI uri = new URI(LinkGuestAccess.address(singleHost, port, scan));
                        final WebSocketClient ws = new WebSocketClient(uri) {
                            private boolean failed = false;

                            // This address did not work out. Only when every one has failed is the user told.
                            private void fail(String message) {
                                synchronized (LinkWalkieTalkieClient.this) {
                                    if (failed) return;
                                    failed = true;
                                    if (resolved || generation.get() != attempt) return;
                                    if (remaining.decrementAndGet() > 0) return;
                                }
                                listener.onError(message != null && !message.isEmpty() ? message : "Could not reach the host");
                            }

                            @Override
                            public void onOpen(ServerHandshake handshakedata) {
                                synchronized (LinkWalkieTalkieClient.this) {
                                    if (resolved || generation.get() != attempt) {
                                        LinkQuiet.bestEffort(() -> close());
                                        return;
                                    }
                                    resolved = true;
                                    client = this;
                                    closePending(this);
                                }
                                Log.i(TAG, "onOpen (" + singleHost + ") — walkie-talkie guest connected");
                                reportPin(scan, myCert);
                                try {
                                    send(new JSONObject().put("type", "join-guest").put("deviceName", localDeviceName).toString());
                                } catch (Exception e) {
                                    listener.onError("Failed to send join message: " + e.getMessage());
                                }
                            }

                            @Override
                            public void onMessage(String message) {
                                if (client == this) handleControlMessage(message);
                            }

                            @Override
                            public void onMessage(java.nio.ByteBuffer bytes) {
                                // No binary traffic on this connection; the audio is WebRTC.
                            }

                            @Override
                            public void onClose(int code, String reason, boolean remote) {
                                // A socket that never became the connection just counts as a failed address.
                                if (client != this) {
                                    fail(reason);
                                    return;
                                }
                                Log.i(TAG, "onClose code=" + code + " reason=" + reason + " remote=" + remote);
                                if (code == 1000 || code == 1001) {
                                    listener.onEnded(reason != null && !reason.isEmpty() ? reason : null);
                                } else {
                                    listener.onClosed(reason != null && !reason.isEmpty() ? reason : ("code " + code));
                                }
                            }

                            @Override
                            public void onError(Exception ex) {
                                if (client != this) {
                                    Log.w(TAG, "Could not reach " + singleHost + ": " + ex);
                                    fail(LinkGuestAccess.errorText(ex));
                                    return;
                                }
                                Log.e(TAG, "onError", ex);
                                listener.onError(LinkGuestAccess.errorText(ex));
                            }
                        };
                        ws.setSocketFactory(LinkGuestAccess.socketFactory(myCert, myKey, scan));
                        pendingClients.add(ws);
                        ws.connect();
                    } catch (Exception e) {
                        Log.w(TAG, "Failed to start connection attempt to " + singleHost, e);
                        synchronized (LinkWalkieTalkieClient.this) {
                            if (resolved || generation.get() != attempt) return;
                            if (remaining.decrementAndGet() > 0) return;
                        }
                        listener.onError("Failed to connect: " + e.getMessage());
                    }
                }
            });
        }

        // An address that never answers would otherwise leave the screen on "Connecting..." forever.
        LinkExecutors.startLoop("link-walkietalkieclient", new Runnable() {
            @Override
            public void run() {
                try {
                    Thread.sleep(CONNECT_TIMEOUT_MS);
                } catch (InterruptedException e) {
                    return;
                }
                synchronized (LinkWalkieTalkieClient.this) {
                    if (resolved || generation.get() != attempt) return;
                    generation.incrementAndGet();
                }
                closePending(null);
                listener.onError("Connection timed out");
            }
        });
    }

    /** Closes every connection attempt still waiting, except `keep`. */
    private void closePending(WebSocketClient keep) {
        for (WebSocketClient c : pendingClients) {
            if (c != keep) {
                LinkQuiet.close(c);
            }
        }
        pendingClients.clear();
    }

    /** Computes the PIN from the host's certificate on the client's SSLSocket, when available. */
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
            Socket socket = client.getSocket();
            if (socket instanceof SSLSocket) {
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
            // Fall back to the host's "pin" message (handleControlMessage).
        }
    }

    private void handleControlMessage(String message) {
        try {
            JSONObject obj = new JSONObject(message);
            String type = obj.optString("type");
            if ("admitted".equals(type)) {
                listener.onAdmitted();
            } else if ("pin".equals(type) && !pinComputedLocally) {
                // A code the host sends cannot prove there is nobody in between (a relay would send a matching one),
                // so it is never shown; only one derived from this TLS session is (LinkGuestCode).
                listener.onPinComputed("--------");
            } else {
                listener.onSignal(type, obj.optString("body", "{}"));
            }
        } catch (Exception ignored) {
            // A malformed message from the host is dropped; the session carries on.
        }
    }

    public void send(String type, String bodyJson) {
        if (client == null) return;
        try {
            JSONObject wrapped = new JSONObject();
            wrapped.put("type", type);
            wrapped.put("body", new JSONObject(bodyJson));
            client.send(wrapped.toString());
        } catch (Exception ignored) {
            // The host may already have gone; WebRTC signalling is retried by the caller.
        }
    }

    public void disconnect() {
        // Makes any attempt still in flight stale, so a late answer from an old address is ignored.
        generation.incrementAndGet();
        closePending(null);
        if (client != null) {
            LinkQuiet.close(client);
            client = null;
        }
    }
}
