package in.rodix.link;

// Trust store: persists paired devices and their pinned certificates. Java counterpart of
// core/trust.rs.
//
// Several instances may be open on the same file (the device manager keeps one, other code opens
// its own), so each instance re-reads the file when it changed on disk since it last looked: a
// cheap check (modification time and length) instead of parsing the file on every lookup. Writes
// replace the file whole (temp file, then rename), so an interrupted write cannot lose every pairing.

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.HashMap;
import java.util.Map;

public class LinkTrustStore {
    private static final String TAG = "LinkTrustStore";

    public static class TrustedDevice {
        public final String deviceId;
        public final String deviceName;
        public final byte[] certDer;
        public final long pairedAt;
        public String lastKnownIp;
        /** The device's Tailscale address, learned while connected; used to reach it away from the LAN. */
        public String tailscaleIp;

        public TrustedDevice(String deviceId, String deviceName, byte[] certDer, long pairedAt) {
            this(deviceId, deviceName, certDer, pairedAt, null);
        }

        public TrustedDevice(String deviceId, String deviceName, byte[] certDer, long pairedAt, String lastKnownIp) {
            this.deviceId = deviceId;
            this.deviceName = deviceName;
            this.certDer = certDer;
            this.pairedAt = pairedAt;
            this.lastKnownIp = lastKnownIp;
        }

        public X509Certificate certificate() throws Exception {
            CertificateFactory cf = CertificateFactory.getInstance("X.509");
            return (X509Certificate) cf.generateCertificate(new java.io.ByteArrayInputStream(certDer));
        }
    }

    private final File file;
    private final Map<String, TrustedDevice> devices = new HashMap<>();
    // What the file looked like when this instance last read or wrote it.
    private long loadedModified = -1;
    private long loadedLength = -1;
    // computePoolHash() runs on every heartbeat; it only changes with the device list.
    private String cachedPoolHash;
    // The "id:fingerprint" of this device that cachedPoolHash was computed with.
    private String cachedPoolHashSelf;

    private static LinkTrustStore instance;

    /** One shared, already-parsed store per process; all methods are synchronized. */
    public static synchronized LinkTrustStore getInstance(Context context) {
        if (instance == null) instance = new LinkTrustStore(context.getApplicationContext());
        return instance;
    }

    // Kept for what lives beside the list in app storage (the remembered device types).
    private final Context appContext;

    /** The app context this store reads and writes in. */
    public Context context() {
        return appContext;
    }

    public LinkTrustStore(Context context) {
        appContext = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        file = new File(context.getFilesDir(), "link-config/trusted-devices.json");
        load();
    }

    private void load() {
        long modified = file.lastModified();
        long length = file.length();
        try {
            if (file.exists()) {
                String raw = new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
                JSONArray arr = new JSONArray(raw);
                Map<String, TrustedDevice> parsed = new HashMap<>();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.getJSONObject(i);
                    String deviceId = obj.getString("deviceId");
                    byte[] certDer = android.util.Base64.decode(obj.getString("certDer"), android.util.Base64.DEFAULT);
                    TrustedDevice loaded = new TrustedDevice(
                            deviceId,
                            obj.getString("deviceName"),
                            certDer,
                            obj.optLong("pairedAt", 0),
                            obj.optString("lastKnownIp", null));
                    loaded.tailscaleIp = obj.optString("tailscaleIp", null);
                    parsed.put(deviceId, loaded);
                }
                devices.clear();
                devices.putAll(parsed);
            } else {
                devices.clear();
            }
        } catch (Exception e) {
            // Corrupt file: keep what this instance already had (empty on first load).
            android.util.Log.e(TAG, "Could not read the trust store", e);
        }
        loadedModified = modified;
        loadedLength = length;
        cachedPoolHash = null;
    }

    /** Picks up a write made through another instance since this one last looked. */
    private void refreshIfChanged() {
        if (file.lastModified() != loadedModified || file.length() != loadedLength) {
            load();
        }
    }

    private void persist() {
        cachedPoolHash = null;
        try {
            file.getParentFile().mkdirs();
            JSONArray arr = new JSONArray();
            for (TrustedDevice d : devices.values()) {
                JSONObject obj = new JSONObject();
                obj.put("deviceId", d.deviceId);
                obj.put("deviceName", d.deviceName);
                obj.put("certDer", android.util.Base64.encodeToString(d.certDer, android.util.Base64.DEFAULT));
                obj.put("pairedAt", d.pairedAt);
                if (d.lastKnownIp != null) obj.put("lastKnownIp", d.lastKnownIp);
                if (d.tailscaleIp != null) obj.put("tailscaleIp", d.tailscaleIp);
                arr.put(obj);
            }
            // Written beside the real file and renamed over it, so a crash mid-write leaves the old list.
            File tmp = new File(file.getParentFile(), file.getName() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(arr.toString(2).getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            if (!tmp.renameTo(file)) {
                tmp.delete();
                throw new java.io.IOException("rename failed");
            }
            loadedModified = file.lastModified();
            loadedLength = file.length();
        } catch (Exception e) {
            throw new RuntimeException("Failed to persist trust store", e);
        }
    }

    public synchronized boolean isPaired(String deviceId) {
        refreshIfChanged();
        return devices.containsKey(deviceId);
    }

    public synchronized TrustedDevice get(String deviceId) {
        refreshIfChanged();
        return devices.get(deviceId);
    }

    public synchronized void pair(TrustedDevice device) {
        refreshIfChanged();
        // Pairing it again lifts both kinds of removal, and is newer than them even when the clocks disagree.
        Removals removals = loadRemovals();
        Long removedAt = removals.pool.remove(device.deviceId);
        Long localAt = removals.local.remove(device.deviceId);
        if (removedAt != null || localAt != null) {
            saveRemovals(removals);
            long newest = Math.max(removedAt != null ? removedAt : Long.MIN_VALUE, localAt != null ? localAt : Long.MIN_VALUE);
            // Saturating: a removal time can come from a peer and be as large as Long.MAX_VALUE.
            long after = newest == Long.MAX_VALUE ? Long.MAX_VALUE : newest + 1;
            if (device.pairedAt < after) {
                TrustedDevice bumped = new TrustedDevice(device.deviceId, device.deviceName, device.certDer,
                        after, device.lastKnownIp);
                bumped.tailscaleIp = device.tailscaleIp;
                device = bumped;
            }
        }
        devices.put(device.deviceId, device);
        persist();
    }

    // Removals, as device id -> when (ms), in removed-devices.json (same file and layout as
    // core/trust.rs). Pool removals: membership is a last-writer-wins set, a device is in the pool
    // when its pairing is newer than its removal; they are kept and passed on in pool lists so a
    // member that was offline cannot bring the device back. Local removals ("local": true): devices
    // this one let go of on its own account (the device said it unpaired this one, or it was unpaired
    // here). They are never passed on and never make this device tell others to drop the device; they
    // only stop a pool list from bringing it back here unless the list carries a newer pairing.
    private static final class Removals {
        final java.util.Map<String, Long> pool = new HashMap<>();
        final java.util.Map<String, Long> local = new HashMap<>();
    }

    private File removedFile() {
        return new File(file.getParentFile(), "removed-devices.json");
    }

    private Removals loadRemovals() {
        Removals out = new Removals();
        try {
            File f = removedFile();
            if (f.exists()) {
                JSONArray arr = new JSONArray(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.getJSONObject(i);
                    (o.optBoolean("local", false) ? out.local : out.pool).put(o.getString("deviceId"), o.getLong("removedAt"));
                }
            }
        } catch (Exception e) {
            android.util.Log.e(TAG, "Could not read the removed-devices list", e);
        }
        return out;
    }

    private void saveRemovals(Removals removals) {
        try {
            file.getParentFile().mkdirs();
            JSONArray arr = new JSONArray();
            for (java.util.Map.Entry<String, Long> e : removals.pool.entrySet()) {
                arr.put(new JSONObject().put("deviceId", e.getKey()).put("removedAt", e.getValue()));
            }
            for (java.util.Map.Entry<String, Long> e : removals.local.entrySet()) {
                arr.put(new JSONObject().put("deviceId", e.getKey()).put("removedAt", e.getValue()).put("local", true));
            }
            File tmp = new File(file.getParentFile(), "removed-devices.json.tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(arr.toString().getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            if (!tmp.renameTo(removedFile())) {
                tmp.delete();
                throw new java.io.IOException("rename failed");
            }
        } catch (Exception e) {
            // An unsaved removal lets a member that was offline bring the device back after a restart.
            android.util.Log.e(TAG, "Could not save the removed-devices list", e);
        }
    }

    /** When this device was removed from the pool, or null. */
    public synchronized Long removedAt(String deviceId) {
        return loadRemovals().pool.get(deviceId);
    }

    /** When this device let go of deviceId on its own account (see Removals), or null. */
    public synchronized Long locallyRemovedAt(String deviceId) {
        return loadRemovals().local.get(deviceId);
    }

    /** Every pool removal this device knows of, for pool lists. Local removals are not included. */
    public synchronized java.util.Map<String, Long> removals() {
        return loadRemovals().pool;
    }

    /** Records that deviceId was removed at `at` and drops it if its pairing is not newer. Returns whether
     *  anything changed, so a removal is only passed on once. */
    public synchronized boolean removeDevice(String deviceId, long at) {
        refreshIfChanged();
        boolean changed = false;
        Removals removals = loadRemovals();
        Long known = removals.pool.get(deviceId);
        if (known == null || known < at) {
            removals.pool.put(deviceId, at);
            saveRemovals(removals);
            changed = true;
        }
        TrustedDevice dev = devices.get(deviceId);
        if (dev != null && dev.pairedAt <= at) {
            devices.remove(deviceId);
            persist();
            changed = true;
        }
        return changed;
    }

    /** Lets go of a device and remembers when (a local removal), so a pool list that still names it
     *  with the pairing dropped here cannot bring it straight back. Both sides of an unpair call this. */
    public synchronized void unpair(String deviceId) {
        refreshIfChanged();
        TrustedDevice removed = devices.remove(deviceId);
        if (removed == null) return;
        persist();
        long at = Math.max(System.currentTimeMillis(), removed.pairedAt);
        Removals removals = loadRemovals();
        Long known = removals.local.get(deviceId);
        if (known == null || known < at) {
            removals.local.put(deviceId, at);
            saveRemovals(removals);
        }
    }

    /** Lets go of a device without remembering it: leaving the pool, so joining again brings everyone back. */
    public synchronized void forget(String deviceId) {
        refreshIfChanged();
        if (devices.remove(deviceId) != null) persist();
    }

    /** The paired device whose certificate carries this public key (SubjectPublicKeyInfo), or null.
     *  Guest servers only see the connecting key; a match means the device is already paired. */
    public TrustedDevice findByPublicKey(byte[] publicKeyDer) {
        if (publicKeyDer == null) return null;
        for (TrustedDevice device : list()) {
            try {
                if (java.util.Arrays.equals(device.certificate().getPublicKey().getEncoded(), publicKeyDer)) return device;
            } catch (Exception ignored) {
                // An unparsable stored certificate simply does not match.
            }
        }
        return null;
    }

    /** The pinned fingerprints of every paired device, for a server only they may use (LinkPinning.trusted). */
    public java.util.List<String> fingerprints() {
        java.util.List<String> out = new java.util.ArrayList<>();
        for (TrustedDevice device : list()) {
            try {
                out.add(LinkTls.fingerprint(device.certificate()));
            } catch (Exception ignored) {
                // An unreadable stored certificate cannot match anything.
            }
        }
        return out;
    }

    /** A snapshot of the paired devices, safe to iterate while the store changes. */
    public synchronized java.util.Collection<TrustedDevice> list() {
        refreshIfChanged();
        return new java.util.ArrayList<>(devices.values());
    }

    public synchronized void rename(String deviceId, String newName) {
        refreshIfChanged();
        TrustedDevice dev = devices.get(deviceId);
        if (dev != null) {
            TrustedDevice renamed = new TrustedDevice(
                dev.deviceId,
                newName,
                dev.certDer,
                dev.pairedAt,
                dev.lastKnownIp
            );
            renamed.tailscaleIp = dev.tailscaleIp;
            devices.put(deviceId, renamed);
            persist();
        }
    }

    /** Records a paired device's Tailscale address. */
    public synchronized void updateTailscaleIp(String deviceId, String ip) {
        refreshIfChanged();
        TrustedDevice dev = devices.get(deviceId);
        if (dev != null && LinkTailscale.isTailscaleAddr(ip) && !ip.equals(dev.tailscaleIp)) {
            dev.tailscaleIp = ip;
            persist();
        }
    }

    public synchronized void updateLastKnownIp(String deviceId, String ip) {
        // A tunnel's loopback address would make the next dial reach this device itself.
        if (LinkInternet.isTunnelAddr(ip)) return;
        // The LAN address is what is remembered here; an address through Tailscale is kept apart.
        if (LinkTailscale.isTailscaleAddr(ip)) {
            updateTailscaleIp(deviceId, ip);
            return;
        }
        refreshIfChanged();
        TrustedDevice dev = devices.get(deviceId);
        if (dev != null && (dev.lastKnownIp == null || !dev.lastKnownIp.equals(ip))) {
            dev.lastKnownIp = ip;
            persist();
        }
    }

    /**
     * Hash of the whole pool: every paired device plus this one. This device is included so that
     * two members of the same pool compute the same value; a hash of the peers alone differs on
     * every device and made each heartbeat trigger a full list exchange.
     */
    public synchronized String computePoolHash(String selfId, String selfFingerprint) {
        refreshIfChanged();
        String selfKey = selfId + ":" + selfFingerprint;
        if (cachedPoolHash != null && selfKey.equals(cachedPoolHashSelf)) return cachedPoolHash;
        java.util.TreeMap<String, String> entries = new java.util.TreeMap<>();
        for (TrustedDevice d : devices.values()) {
            String fp;
            try {
                fp = LinkTls.fingerprint(d.certificate());
            } catch (Exception e) {
                fp = "unknown";
            }
            entries.put(d.deviceId, fp);
        }
        if (selfId != null) entries.put(selfId, selfFingerprint != null ? selfFingerprint : "unknown");
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : entries.entrySet()) {
            if (sb.length() > 0) sb.append("|");
            sb.append(e.getKey()).append(":").append(e.getValue());
        }
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(sb.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hexString = new StringBuilder();
            for (byte b : hash) {
                String hex = Integer.toHexString(0xff & b);
                if (hex.length() == 1) hexString.append('0');
                hexString.append(hex);
            }
            cachedPoolHash = hexString.substring(0, Math.min(16, hexString.length()));
            cachedPoolHashSelf = selfKey;
            return cachedPoolHash;
        } catch (Exception e) {
            return "";
        }
    }
}

