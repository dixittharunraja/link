package in.rodix.link;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

// The small amount of HTTP/1.1 the browser portal (LinkWebShare) speaks: reading a request head,
// headers and a Range, writing a response, and making a browser's file name safe to save. Split out
// so the portal class holds the session logic only.
final class LinkHttp {
    private LinkHttp() {}

    static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        int window = 0;
        int b;
        while ((b = in.read()) != -1) {
            buffer.write(b);
            window = (window << 8) | b;
            if (window == 0x0D0A0D0A) return buffer.toString("ISO-8859-1"); // end of the headers
            if (buffer.size() > 8192) return null;
        }
        return null;
    }

    static long headerLong(String[] headerLines, String name) {
        for (String line : headerLines) {
            if (line.toLowerCase(java.util.Locale.ROOT).startsWith(name + ":")) {
                try {
                    return Long.parseLong(line.substring(name.length() + 1).trim());
                } catch (NumberFormatException e) {
                    return -1;
                }
            }
        }
        return -1;
    }

    static String safeName(String raw) {
        if (raw == null) return "file";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            sb.append(c < 0x20 || c == 0x7f || c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|' ? '_' : c);
        }
        String name = sb.toString().trim();
        while (name.startsWith(".")) name = name.substring(1);
        if (name.isEmpty()) return "file";
        return name.length() > 200 ? name.substring(name.length() - 200) : name;
    }

    static File uniqueFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists() && !new File(dir, name + ".part").exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int n = 1; n < 10_000; n++) {
            candidate = new File(dir, stem + " (" + n + ")" + ext);
            if (!candidate.exists() && !new File(dir, candidate.getName() + ".part").exists()) return candidate;
        }
        return new File(dir, stem + "-" + System.currentTimeMillis() + ext);
    }

    static String header(String[] lines, String name) {
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon > 0 && lines[i].substring(0, colon).trim().equalsIgnoreCase(name)) return lines[i].substring(colon + 1).trim();
        }
        return null;
    }

    /** A single "bytes=a-b" range (either bound optional) against a known size, as {start, end}
     *  inclusive; null when absent, malformed or unsatisfiable, in which case the whole file is sent. */
    static long[] parseRange(String header, long size) {
        if (header == null || size <= 0 || !header.startsWith("bytes=") || header.indexOf(',') >= 0) return null;
        String spec = header.substring(6).trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return null;
        try {
            String a = spec.substring(0, dash).trim();
            String b = spec.substring(dash + 1).trim();
            long start;
            long end = size - 1;
            if (a.isEmpty()) {
                if (b.isEmpty()) return null;
                start = Math.max(0, size - Long.parseLong(b));
            } else {
                start = Long.parseLong(a);
                if (!b.isEmpty()) end = Math.min(end, Long.parseLong(b));
            }
            return start <= end && start >= 0 ? new long[]{start, end} : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    static void respond(OutputStream out, int status, String type, byte[] body) throws IOException {
        String reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 403 ? "Forbidden" : status == 404 ? "Not Found"
                : status == 410 ? "Gone" : status == 411 ? "Length Required" : status == 429 ? "Too Many Requests" : "Error";
        String head = "HTTP/1.1 " + status + " " + reason + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length
                + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    static String queryParam(String query, String key) {
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && pair.substring(0, eq).equals(key)) {
                try {
                    return java.net.URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                } catch (Exception e) {
                    return "";
                }
            }
        }
        return "";
    }
}
