package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import in.rodix.link.security.LinkPolicy;
import in.rodix.link.crypto.LinkPairingProtocol;
import in.rodix.link.net.LinkPoolMerge;

// Decides whether an incoming pair request may reach the user as a prompt. Kept apart from the
// connection registry in LinkDeviceManager because it owns its own state (the pairing window, the
// rate limiter, the replay guard) and is the one gate a stranger's packet meets before any UI.

final class LinkPairAdmission {
    // When new devices may pair, and the one-time token in this device's QR.
    private final LinkPairingWindow pairingWindow = new LinkPairingWindow();
    // Pair requests one address may make per minute: enough to retry after a mistaken Reject, too
    // few to spam prompts. Same limit as the desktop (5 per 60 s).
    private final LinkPolicy.RateLimiter pairRequestLimiter = new LinkPolicy.RateLimiter(5, 60_000);
    // Which certificate used each recent pair timestamp (see LinkPolicy.PairReplayGuard).
    private final LinkPolicy.PairReplayGuard pairReplayGuard = new LinkPolicy.PairReplayGuard();
    // Device Visibility, read when a request arrives; set by LinkCore.
    private volatile java.util.function.BooleanSupplier visibility = () -> false;

    void setVisibilitySupplier(java.util.function.BooleanSupplier supplier) {
        this.visibility = supplier;
    }

    String openWindow() {
        return pairingWindow.open(System.currentTimeMillis());
    }

    String refreshToken() {
        return pairingWindow.refresh(System.currentTimeMillis());
    }

    void closeWindow() {
        pairingWindow.close();
    }
    /** The outcome of judging a pair request (see judge). */
    enum Verdict {
        /** Not v2: passed on so the pairing handler refuses it with the "version" reason. Nothing was spent. */
        OLD_VERSION,
        RATE_LIMITED, STALE, NO_CERTIFICATE, REPLAYED,
        CLOSED, BAD_TOKEN, CONFLICT,
        /** Admitted: an ordinary request (visible device) or a valid QR token, which is now used up. */
        MANUAL, QR;

        boolean admitted() {
            return this == OLD_VERSION || this == MANUAL || this == QR;
        }
    }

    /**
     * The order of the checks, with no connection or Android types so it can be tested: version first (an old
     * request spends nothing but a rate-limit slot), then the per-address rate limit, freshness, the
     * certificate and the replay guard, and the QR one-time token last, so only a request that passed
     * everything else can use it up.
     */
    static Verdict judge(Object version, long timestamp, String token, String ip, String fingerprint, boolean visible, long nowMs,
                         LinkPolicy.RateLimiter limiter, LinkPolicy.PairReplayGuard guard, LinkPairingWindow window) {
        boolean v2 = LinkPairingProtocol.Incoming.speaksV2(version);
        if (!limiter.tryAcquire(ip, nowMs)) return Verdict.RATE_LIMITED;
        if (!v2) return Verdict.OLD_VERSION;
        long nowSeconds = nowMs / 1000;
        if (!LinkPolicy.isFreshPairTimestamp(timestamp, nowSeconds)) return Verdict.STALE;
        if (fingerprint == null) return Verdict.NO_CERTIFICATE;
        if (!guard.admit(fingerprint, timestamp, nowSeconds)) return Verdict.REPLAYED;
        switch (window.admit(token, visible, nowMs)) {
            case QR: return Verdict.QR;
            case MANUAL: return Verdict.MANUAL;
            case CONFLICT: return Verdict.CONFLICT;
            case BAD_TOKEN: return Verdict.BAD_TOKEN;
            default: return Verdict.CLOSED;
        }
    }

    /**
     * Judges a link.pair packet before the pairing handler sees it; false means it was refused (and
     * the sender told) and must be dropped. A request (as opposed to an answer to ours) is judged: a
     * visible device takes ordinary requests, a hidden one only a QR's one-time token, which works
     * once. Anything else is refused without a prompt.
     */
    boolean admit(LinkTransport.PeerConnection conn, LinkDeviceManager.ManagedPeer peer, LinkPacket packet,
                  LinkDeviceManager.Listener listener) {
        boolean isRequest = packet.body.optBoolean("pair", false) && packet.body.has("timestamp");
        if (isRequest && peer.pairing.getState() != LinkPairingHandler.PairState.REQUESTED) {
            String ip = conn.remoteAddress != null ? LinkPoolMerge.bareIp(conn.remoteAddress) : "";
            String fingerprint;
            try {
                fingerprint = conn.peerCert != null ? LinkTls.fingerprint(conn.peerCert) : null;
            } catch (Exception e) {
                fingerprint = null;
            }
            long timestamp = packet.body.optLong("timestamp", 0);
            // A repeat of the request already pending (resent on a connection that replaced the first) is
            // answered by the handler with the same nonce; it spends nothing here (core/transport.rs does the same).
            if (peer.pairing.isPendingRequest(packet.body.optString("commit", null), timestamp)) return true;
            // Before any prompt and before a QR token is used up (core/transport.rs refuse_pair_request);
            // the order is in judge().
            Verdict verdict = judge(packet.body.opt("v"), timestamp, packet.body.optString("token", null), ip, fingerprint,
                    visibility.getAsBoolean(), System.currentTimeMillis(), pairRequestLimiter, pairReplayGuard, pairingWindow);
            if (!verdict.admitted()) {
                android.util.Log.w("LinkPool", "Refused a pair request: " + verdict);
                LinkQuiet.bestEffort(() -> conn.send(new LinkPacket(LinkPairingHandler.PACKET_TYPE_PAIR, new org.json.JSONObject().put("pair", false))));
                if (verdict == Verdict.CONFLICT) {
                    listener.onPairingBlocked(peer.identity != null ? peer.identity.deviceName : null);
                }
                return false;
            }
            peer.pendingViaQr = verdict == Verdict.QR;
            if (verdict == Verdict.QR) {
                // The token was used up and replaced: the QR on screen redraws, so the next device can scan at once.
                String renewed = pairingWindow.currentToken(System.currentTimeMillis());
                if (renewed != null) listener.onPairingTokenRenewed(renewed);
            }
        }
        return true;
    }
}
