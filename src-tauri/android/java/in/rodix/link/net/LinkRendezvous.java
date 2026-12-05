package in.rodix.link.net;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * The pure rules of "Connect over the internet" (LinkInternet), matching core/internet.rs; the shared
 * contract (fixtures/protocol/contract.json: rendezvous, rendezvousSignals) holds the test vectors.
 */
public final class LinkRendezvous {
    private LinkRendezvous() {}

    /** What a device signs for the service's challenge; matches SIGNED_PREFIX in cloud/rendezvous/src/verify.js. */
    public static final String SIGNED_PREFIX = "link-rendezvous-v1:";

    private static final int MAX_SESSION = 64;
    private static final int MAX_SDP = 12 * 1024;

    public static String signedMessage(String nonce) {
        return SIGNED_PREFIX + nonce;
    }

    public static byte[] signedBytes(String nonce) {
        return signedMessage(nonce).getBytes(StandardCharsets.UTF_8);
    }

    /** A device's address on the service: the SHA-256 of its certificate in lower-case hex. */
    public static String address(byte[] certDer) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(certDer);
            StringBuilder out = new StringBuilder(64);
            for (byte b : hash) out.append(String.format("%02x", b & 0xff));
            return out.toString();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** Whether a connection's address is a tunnel's: both ends hand the channel to Link over loopback. */
    public static boolean isTunnelAddr(String ip) {
        if (ip == null) return false;
        String clean = ip.startsWith("::ffff:") ? ip.substring(7) : ip;
        return clean.startsWith("127.") || clean.equals("::1") || clean.equals("0:0:0:0:0:0:0:1");
    }

    /** A wss:// address of sensible length, or empty (the built-in service); matches valid_server. */
    public static boolean validServer(String server) {
        if (server == null) return false;
        String s = server.trim();
        if (s.isEmpty()) return true;
        if (s.length() > 256 || !s.startsWith("wss://")) return false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (Character.isWhitespace(c) || Character.isISOControl(c)) return false;
        }
        String rest = s.substring(6);
        int end = rest.length();
        for (char stop : new char[] {'/', '?', '#'}) {
            int at = rest.indexOf(stop);
            if (at >= 0 && at < end) end = at;
        }
        return end > 0;
    }

    /** A WebRTC offer or answer one device sent another through the service. */
    public static final class Signal {
        public final boolean offer;
        public final String session;
        public final String sdp;

        Signal(boolean offer, String session, String sdp) {
            this.offer = offer;
            this.session = session;
            this.sdp = sdp;
        }
    }

    /** Reads a signal's data as parse_signal does on the PC; null when it is not a valid one. */
    public static Signal parseSignal(JSONObject data) {
        if (data == null) return null;
        String kind = data.opt("kind") instanceof String ? data.optString("kind") : "";
        boolean offer;
        if (kind.equals("offer")) offer = true;
        else if (kind.equals("answer")) offer = false;
        else return null;
        if (!(data.opt("session") instanceof String) || !(data.opt("sdp") instanceof String)) return null;
        String session = data.optString("session");
        String sdp = data.optString("sdp");
        if (session.isEmpty() || session.length() > MAX_SESSION || sdp.isEmpty() || sdp.length() > MAX_SDP) return null;
        for (int i = 0; i < session.length(); i++) {
            char c = session.charAt(i);
            boolean alnum = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
            if (!alnum) return null;
        }
        return new Signal(offer, session, sdp);
    }
}
