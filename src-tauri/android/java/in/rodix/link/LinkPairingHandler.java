package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.util.LinkErrorCode;
import in.rodix.link.security.LinkPolicy;
import in.rodix.link.crypto.LinkPairingProtocol;

// Pairing state machine for one connection, speaking pairing v2 (LinkPairingProtocol.java, which must
// match core/pairing.rs). Trust-on-first-use with a code both screens show: the requester commits to a
// nonce, the responder answers with its own, the requester reveals, and only then do both show the code.
// LinkDeviceManager runs the rate limit, freshness and QR checks on a request before it reaches here.

import org.json.JSONObject;

import java.security.PublicKey;

public class LinkPairingHandler {
    public enum PairState { NOT_PAIRED, REQUESTED, REQUESTED_BY_PEER, PAIRED }

    public static final String PACKET_TYPE_PAIR = "link.pair";
    private static final long PAIRING_TIMEOUT_MS = 30 * 1000;
    static final String NO_NONCE_MESSAGE =
            "The other device did not continue pairing. Make sure Link is up to date on both devices, then try again.";

    public interface Listener {
        void onSendPacket(LinkPacket packet);
        void onIncomingPairRequest();
        /** code is one of LinkErrorCode; reason is English text for the log. */
        void onPairingFailed(String code, String reason);
        void onPairingSuccessful();
        void onUnpaired();
    }

    // Guarded by this: packets arrive on the connection's reader thread, user actions on the plugin's
    // call threads, timeouts on the main thread.
    private PairState state;
    // The one-time token from a scanned QR, sent with the request this side makes.
    private String outgoingToken;
    private LinkPairingProtocol.Outgoing outgoing;
    private LinkPairingProtocol.Incoming incoming;
    // The code once both nonces are in (either direction); null before.
    private String code;
    private final PublicKey myPublicKey;
    private final PeerKeyProvider peerKeyProvider;
    private final Listener listener;
    private final android.os.Handler timeoutHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private Runnable timeoutRunnable;

    public interface PeerKeyProvider {
        PublicKey get();
    }

    public LinkPairingHandler(PairState initialState, PublicKey myPublicKey, PeerKeyProvider peerKeyProvider, Listener listener) {
        this.state = initialState;
        this.myPublicKey = myPublicKey;
        this.peerKeyProvider = peerKeyProvider;
        this.listener = listener;
    }

    public synchronized PairState getState() {
        return state;
    }

    public synchronized void setPairState(PairState newState) {
        clearTimeout();
        this.state = newState;
        if (newState == PairState.PAIRED || newState == PairState.NOT_PAIRED) clearExchange();
    }

    /**
     * In-flight pairing state carried across a connection swap. When both devices dial each other,
     * LinkDeviceManager's tie-break can replace a connection mid-handshake; without this, a
     * REQUESTED/REQUESTED_BY_PEER state would be lost, leaving the two sides out of step.
     */
    public static class Snapshot {
        final PairState state;
        final LinkPairingProtocol.Outgoing outgoing;
        final LinkPairingProtocol.Incoming incoming;
        final String code;
        Snapshot(PairState state, LinkPairingProtocol.Outgoing outgoing, LinkPairingProtocol.Incoming incoming, String code) {
            this.state = state;
            this.outgoing = outgoing;
            this.incoming = incoming;
            this.code = code;
        }
    }

    public synchronized Snapshot snapshot() {
        return new Snapshot(state, outgoing, incoming, code);
    }

    /** Takes over the old connection's pairing, and repeats this side's last step on the new one, since the
     *  peer may have missed it: the request before its nonce came (without the QR token, which the first
     *  one used), the reveal after. The peer answers a repeat without spending anything again. */
    public synchronized void restore(Snapshot snapshot) {
        this.state = snapshot.state;
        this.outgoing = snapshot.outgoing;
        this.incoming = snapshot.incoming;
        this.code = snapshot.code;
        if (state == PairState.REQUESTED || state == PairState.REQUESTED_BY_PEER) {
            startTimeout();
        }
        if (state == PairState.REQUESTED && outgoing != null) {
            if (outgoing.isRevealed()) sendReveal(); else sendRequest(false);
        }
    }

    private void clearExchange() {
        outgoing = null;
        incoming = null;
        code = null;
        notifyAll();
    }

    private void clearTimeout() {
        if (timeoutRunnable != null) {
            timeoutHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
    }

    private void startTimeout() {
        clearTimeout();
        timeoutRunnable = this::onTimeout;
        timeoutHandler.postDelayed(timeoutRunnable, PAIRING_TIMEOUT_MS);
    }

    private synchronized void onTimeout() {
        timeoutRunnable = null;
        if (state != PairState.REQUESTED && state != PairState.REQUESTED_BY_PEER) return;
        send(refusal(null));
        state = PairState.NOT_PAIRED;
        clearExchange();
        listener.onPairingFailed(LinkErrorCode.UNREACHABLE, "Timed out");
    }

    private void send(JSONObject body) {
        listener.onSendPacket(new LinkPacket(PACKET_TYPE_PAIR, body));
    }

    private static JSONObject refusal(String error) {
        try {
            JSONObject body = new JSONObject().put("pair", false);
            if (error != null) body.put("error", error);
            return body;
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private void sendRequest(boolean withToken) {
        try {
            JSONObject body = new JSONObject();
            body.put("pair", true);
            body.put("timestamp", outgoing.timestamp);
            body.put("v", LinkPairingProtocol.VERSION);
            body.put("commit", outgoing.commitment());
            if (withToken && outgoingToken != null) body.put("token", outgoingToken);
            send(body);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private void sendReveal() {
        try {
            send(new JSONObject().put("pairReveal", outgoing.revealHex()));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private void sendNonce() {
        try {
            send(new JSONObject().put("pairNonce", incoming.nonceHex()));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private byte[] peerKeyBytes() {
        PublicKey peerKey = peerKeyProvider.get();
        return peerKey != null ? peerKey.getEncoded() : null;
    }

    /** Whether a request repeats the one now pending (same commitment and timestamp), so admission is not run again. */
    public synchronized boolean isPendingRequest(String commitHex, long timestamp) {
        return state == PairState.REQUESTED_BY_PEER && incoming != null && incoming.isSameRequest(commitHex, timestamp);
    }

    /** Call with every incoming link.pair packet from this peer. */
    public synchronized void packetReceived(LinkPacket packet) {
        JSONObject body = packet.body;
        // Steps 2 and 3 of v2 carry no "pair" field.
        if (body.has("pairNonce")) {
            onNonce(body.optString("pairNonce", null));
            return;
        }
        if (body.has("pairReveal")) {
            onReveal(body.optString("pairReveal", null));
            return;
        }
        boolean wantsPair = body.optBoolean("pair", false);

        if (wantsPair) {
            if (!body.has("timestamp")) {
                onAccepted();
                return;
            }
            switch (state) {
                case REQUESTED:
                    // Both asked at once: this side's request goes on; the peer answers it.
                    break;
                case REQUESTED_BY_PEER:
                case PAIRED:
                case NOT_PAIRED: {
                    long timestamp = body.optLong("timestamp", -1);
                    String commit = body.optString("commit", null);
                    long now = System.currentTimeMillis();
                    // A repeat of the pending request (resent on a replacing connection): the same nonce again.
                    if (state == PairState.REQUESTED_BY_PEER && incoming != null && incoming.isSameRequest(commit, timestamp)) {
                        if (!incoming.isRevealed()) sendNonce();
                        return;
                    }
                    // Everything that can refuse the request is checked before anything changes: a refused
                    // request (an older Link, a stale clock, a malformed commitment) must not undo an existing
                    // pairing or a request in progress.
                    LinkPairingProtocol.Incoming candidate;
                    try {
                        candidate = LinkPairingProtocol.Incoming.fromRequest(body.opt("v"), commit, timestamp, LinkPairingProtocol.randomNonce(), now);
                    } catch (LinkPairingProtocol.RefusedException e) {
                        boolean version = e.reason == LinkPairingProtocol.Refusal.VERSION_MISMATCH;
                        // An older Link (or a version stripped on the way): refused with a reason it can show.
                        send(refusal(version ? LinkPairingProtocol.ERROR_VERSION : null));
                        if (version) listener.onPairingFailed(LinkErrorCode.VERSION, LinkPairingProtocol.VERSION_MISMATCH_MESSAGE);
                        return;
                    }
                    if (!LinkPolicy.isFreshPairTimestamp(timestamp, now / 1000)) {
                        send(refusal(null));
                        listener.onPairingFailed(LinkErrorCode.REFUSED, "Device clocks are out of sync");
                        return;
                    }
                    if (state == PairState.PAIRED) {
                        state = PairState.NOT_PAIRED;
                        listener.onUnpaired();
                    }
                    incoming = candidate;
                    code = null;
                    state = PairState.REQUESTED_BY_PEER;
                    startTimeout();
                    // No prompt yet: it waits for the reveal (onReveal).
                    sendNonce();
                    break;
                }
            }
        } else {
            switch (state) {
                case NOT_PAIRED:
                    break;
                case REQUESTED:
                case REQUESTED_BY_PEER:
                    clearTimeout();
                    state = PairState.NOT_PAIRED;
                    clearExchange();
                    if (LinkPairingProtocol.ERROR_VERSION.equals(body.optString("error", null))) {
                        listener.onPairingFailed(LinkErrorCode.VERSION, LinkPairingProtocol.VERSION_MISMATCH_MESSAGE);
                    } else {
                        listener.onPairingFailed(LinkErrorCode.REFUSED, "Rejected by other peer");
                    }
                    break;
                case PAIRED:
                    // Only an explicit unpair ends a pairing. A plain refusal, or a device that has not
                    // heard of this one yet (it was offline while it was paired), must not undo it.
                    if (body.optBoolean("unpair", false)) {
                        state = PairState.NOT_PAIRED;
                        listener.onUnpaired();
                    }
                    break;
            }
        }
    }

    /** Step 2 arrived: reveal this side's nonce; the code is now known (verificationKey stops waiting). */
    private void onNonce(String nonceHex) {
        if (state != PairState.REQUESTED || outgoing == null) return; // nobody asked for it
        byte[] peerKey = peerKeyBytes();
        if (peerKey == null) return;
        try {
            code = outgoing.onNonce(nonceHex, myPublicKey.getEncoded(), peerKey, System.currentTimeMillis());
        } catch (LinkPairingProtocol.RefusedException e) {
            // Only the first nonce counts: the code on screen cannot be changed afterwards.
            if (e.reason == LinkPairingProtocol.Refusal.OUT_OF_ORDER) return;
            clearTimeout();
            send(refusal(null));
            state = PairState.NOT_PAIRED;
            clearExchange();
            listener.onPairingFailed(LinkErrorCode.VERSION, NO_NONCE_MESSAGE);
            return;
        }
        sendReveal();
        notifyAll();
    }

    /** Step 3 arrived: if the reveal matches the commitment, ask the user, with the code. */
    private void onReveal(String revealHex) {
        if (state != PairState.REQUESTED_BY_PEER || incoming == null) return;
        byte[] peerKey = peerKeyBytes();
        if (peerKey == null) return;
        try {
            code = incoming.onReveal(revealHex, myPublicKey.getEncoded(), peerKey, System.currentTimeMillis());
        } catch (LinkPairingProtocol.RefusedException e) {
            if (e.reason == LinkPairingProtocol.Refusal.OUT_OF_ORDER) return; // a repeat; the prompt is up
            clearTimeout();
            send(refusal(null));
            state = PairState.NOT_PAIRED;
            clearExchange();
            return;
        }
        listener.onIncomingPairRequest();
    }

    /** The peer accepted. Only taken after the nonces were exchanged, so the user saw the real code. */
    private void onAccepted() {
        if (state != PairState.REQUESTED || outgoing == null) return; // unsolicited: ignored
        clearTimeout();
        if (!outgoing.isRevealed()) {
            // An older Link that showed its own prompt and accepted. Not trusted here; it is told to let go too.
            // Best effort: the older peer times out on its own if the notice never arrives.
            LinkQuiet.bestEffort(() -> send(refusal(LinkPairingProtocol.ERROR_VERSION).put("unpair", true)));
            state = PairState.NOT_PAIRED;
            clearExchange();
            listener.onPairingFailed(LinkErrorCode.VERSION, LinkPairingProtocol.VERSION_MISMATCH_MESSAGE);
            return;
        }
        pairingDone();
    }

    /** Call to initiate pairing with this peer (user tapped "Pair"). */
    public boolean requestPairing() {
        return requestPairing(null);
    }

    /** As requestPairing(), carrying the one-time token of a scanned QR code. */
    public synchronized boolean requestPairing(String token) {
        clearTimeout();
        outgoingToken = token;

        if (state == PairState.PAIRED) {
            listener.onPairingFailed(LinkErrorCode.OTHER, "Already paired");
            return false;
        }
        if (state == PairState.REQUESTED_BY_PEER && incoming != null && incoming.isRevealed()) {
            return acceptPairing();
        }

        incoming = null;
        code = null;
        outgoing = new LinkPairingProtocol.Outgoing(System.currentTimeMillis() / 1000, LinkPairingProtocol.randomNonce(), System.currentTimeMillis());
        state = PairState.REQUESTED;
        startTimeout();
        sendRequest(true);
        return true;
    }

    /** Call to accept an incoming pair request (user tapped "Accept"). Refused before the reveal checked out. */
    public synchronized boolean acceptPairing() {
        if (state != PairState.REQUESTED_BY_PEER || incoming == null || !incoming.isRevealed()) return false;
        clearTimeout();
        try {
            send(new JSONObject().put("pair", true));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
        pairingDone();
        return true;
    }

    /** Call to reject an incoming request, or cancel one this side sent. */
    public synchronized void cancelPairing() {
        clearTimeout();
        state = PairState.NOT_PAIRED;
        clearExchange();
        send(refusal(null));
        listener.onPairingFailed(LinkErrorCode.CANCELLED, "Cancelled by user");
    }

    /** Breaks an existing pairing; the peer cleans up when it receives the unpair packet. */
    public synchronized void unpair() {
        state = PairState.NOT_PAIRED;
        clearExchange();
        try {
            send(new JSONObject().put("pair", false).put("unpair", true));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
        listener.onUnpaired();
    }

    private void pairingDone() {
        state = PairState.PAIRED;
        clearExchange();
        listener.onPairingSuccessful();
    }

    /**
     * The code both screens show (LinkPairingProtocol.code). For a request this side sent, it waits up to
     * LinkPairingProtocol.NONCE_TIMEOUT_MS for the peer's nonce (call it off the main thread and off the
     * connection's reader thread); if none comes, the pairing fails with an update hint and null is returned.
     */
    public synchronized String verificationKey() {
        if (state == PairState.REQUESTED && outgoing != null && !outgoing.isRevealed()) {
            LinkPairingProtocol.Outgoing waitingFor = outgoing;
            long deadline = System.currentTimeMillis() + LinkPairingProtocol.NONCE_TIMEOUT_MS;
            while (outgoing == waitingFor && !waitingFor.isRevealed()) {
                long left = deadline - System.currentTimeMillis();
                if (left <= 0) break;
                try {
                    wait(left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            if (outgoing == waitingFor && !waitingFor.isRevealed()) {
                clearTimeout();
                send(refusal(null));
                state = PairState.NOT_PAIRED;
                clearExchange();
                listener.onPairingFailed(LinkErrorCode.VERSION, NO_NONCE_MESSAGE);
                return null;
            }
        }
        return code;
    }
}
