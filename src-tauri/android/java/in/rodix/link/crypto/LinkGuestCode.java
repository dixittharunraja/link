package in.rodix.link.crypto;

// The code both screens show when a guest joins a tool (input, joystick, walkie-talkie, file transfer,
// audio sink, remote mic, portal). It comes from the TLS session itself, through the keying-material
// exporter (RFC 5705, RFC 8446 section 7.5): both ends of one session export the same bytes, while a
// device in the middle holds two sessions with different secrets and cannot make the two codes agree.
// Must match session_guest_code() in core/guest.rs: same label, no context, 16 bytes, and the first 4
// bytes shown as 8 uppercase hex digits. Both sides assert the same fixed vector.

import android.net.ssl.SSLEngines;
import android.net.ssl.SSLSockets;

import java.util.Locale;

import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLSocket;

public final class LinkGuestCode {
    public static final String LABEL = "EXPORTER-link-guest-code-v1";
    public static final int LENGTH = 16;

    /** Exports keying material from one finished TLS session; the seam JVM tests replace. */
    public interface Exporter {
        public byte[] export(String label, byte[] context, int length) throws Exception;
    }

    private LinkGuestCode() {}

    /** The first 4 exported bytes as 8 uppercase hex digits. */
    public static String format(byte[] exported) {
        StringBuilder sb = new StringBuilder(8);
        for (int i = 0; i < 4; i++) sb.append(String.format("%02x", exported[i] & 0xFF));
        return sb.toString().toUpperCase(Locale.ROOT);
    }

    /** The session's code, or null when nothing could be exported (the handshake has not finished). */
    public static String compute(Exporter exporter) {
        try {
            byte[] exported = exporter.export(LABEL, null, LENGTH);
            return exported != null && exported.length == LENGTH ? format(exported) : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** For a server's connection (the WebSocket servers keep their SSLEngine per connection). */
    public static String of(SSLEngine engine) {
        return engine == null ? null : compute((label, context, length) -> SSLEngines.exportKeyingMaterial(engine, label, context, length));
    }

    /** For a client's socket, after startHandshake(). */
    public static String of(SSLSocket socket) {
        return socket == null ? null : compute((label, context, length) -> SSLSockets.exportKeyingMaterial(socket, label, context, length));
    }
}
