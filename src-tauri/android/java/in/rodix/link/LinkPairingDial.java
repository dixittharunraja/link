package in.rodix.link;

import in.rodix.link.util.LinkExecutors;
import in.rodix.link.util.LinkErrorCode;

import app.tauri.plugin.JSObject;

import static in.rodix.link.LinkConnections.PendingIpWait;
import static in.rodix.link.LinkConnections.sDiscoveredPeers;
import static in.rodix.link.LinkConnections.sPendingConnectWaits;
import static in.rodix.link.LinkConnections.sPendingIpConnectWaits;

// Starting a pairing: with a discovered device (connect first, then ask), or by address, typed or from
// a scanned QR code (whose key fingerprint the answering device must hold). Split out of
// LinkConnections, which keeps discovery and reconnection.
final class LinkPairingDial extends LinkFeature {
    LinkPairingDial(LinkCore core) {
        super(core);
    }

    @LinkMethod
    public void requestPairing(LinkCall call) {
        String deviceId = call.getString("deviceId");
        String pin = core.deviceManager.requestPairing(deviceId);
        if (pin != null) {
            JSObject ret = new JSObject();
            ret.put("verificationKey", pin);
            call.resolve(ret);
            return;
        }

        // No connection yet: discovered but unpaired devices are not auto-connected, so there is
        // nothing to compute a PIN against. Connect to the discovered IP and wait for the identity
        // handshake, since connectTo() returns after TLS but before identity packets arrive.
        JSObject discovered = sDiscoveredPeers.get(deviceId);
        String ip = discovered != null ? discovered.getString("ipAddress") : null;
        if (ip == null) {
            JSObject ret = new JSObject();
            ret.put("verificationKey", (Object) null);
            call.resolve(ret);
            return;
        }

        // @LinkMethod calls run on callExecutor, off the main thread, so blocking here is fine.
        java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        sPendingConnectWaits.put(deviceId, latch);
        boolean connected = false;
        try {
            core.deviceManager.connectTo(ip, LinkTransport.LINK_PORT);
            connected = latch.await(10, java.util.concurrent.TimeUnit.SECONDS);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to connect before pairing", e);
            sPendingConnectWaits.remove(deviceId);
        }

        JSObject ret = new JSObject();
        ret.put("verificationKey", connected ? core.deviceManager.requestPairing(deviceId) : null);
        call.resolve(ret);
    }

    /**
     * A scanned QR names the device's key. Whoever answered must hold it, or something sits between this
     * phone and the device. True when there was no QR to check, or the key matches.
     */
    private boolean matchesScannedFingerprint(String deviceId, String scannedFingerprint) {
        if (scannedFingerprint == null || scannedFingerprint.isEmpty()) return true;
        String actual = core.deviceManager.connectedFingerprintOf(deviceId);
        return actual != null && actual.equalsIgnoreCase(scannedFingerprint);
    }

    @LinkMethod
    public void requestPairingByIp(LinkCall call) {
        String ipListStr = call.getString("ip");
        final String scannedFingerprint = call.getString("fingerprint");
        final String scannedToken = call.getString("token");
        final boolean fromQr = scannedFingerprint != null && !scannedFingerprint.isEmpty()
                && scannedToken != null && !scannedToken.isEmpty();
        if (ipListStr == null) {
            JSObject ret = new JSObject();
            ret.put("pin", (Object) null);
            call.resolve(ret);
            return;
        }

        String[] ips = ipListStr.split(",");
        for (int i = 0; i < ips.length; i++) {
            ips[i] = ips[i].trim();
        }

        // Reuse an existing connection first. With a QR the device is known by its key: it may already be
        // connected over another network (several LANs, USB tethering, a network that just changed), and a new
        // connection to it would be closed as a duplicate and never resolve the wait below.
        String byKey = fromQr ? core.deviceManager.deviceIdForFingerprint(scannedFingerprint) : null;
        if (byKey != null) {
            JSObject ret = new JSObject();
            ret.put("pin", core.deviceManager.requestPairing(byKey, scannedToken));
            ret.put("deviceId", byKey);
            ret.put("verified", true);
            call.resolve(ret);
            return;
        }
        for (String singleIp : ips) {
            String existingDeviceId = core.deviceManager.anyDeviceIdForAddress(singleIp);
            if (existingDeviceId != null) {
                if (fromQr && !matchesScannedFingerprint(existingDeviceId, scannedFingerprint)) {
                    call.reject(LinkErrorCode.REFUSED, "That is not the device in the QR code. Pairing stopped.");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("pin", core.deviceManager.requestPairing(existingDeviceId, fromQr ? scannedToken : null));
                ret.put("deviceId", existingDeviceId);
                ret.put("verified", fromQr);
                call.resolve(ret);
                return;
            }
        }

        final PendingIpWait ipWait = new PendingIpWait();
        for (String singleIp : ips) {
            sPendingIpConnectWaits.put(singleIp, ipWait);
        }

        boolean connected = false;
        try {
            for (final String singleIp : ips) {
                LinkExecutors.run(() -> {
                    try {
                        core.deviceManager.connectTo(singleIp, LinkTransport.LINK_PORT);
                    } catch (Exception e) {
                        android.util.Log.e(TAG, "Failed to connect to " + singleIp + " before pairing", e);
                        sPendingIpConnectWaits.remove(singleIp);
                    }
                });
            }
            connected = ipWait.latch.await(10, java.util.concurrent.TimeUnit.SECONDS);
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to connect before pairing by IP list", e);
        } finally {
            for (String singleIp : ips) {
                sPendingIpConnectWaits.remove(singleIp);
            }
        }

        String resolved = connected ? ipWait.resolvedDeviceId : null;
        // The device may have come in on a connection of its own meanwhile (it dials paired and pairing
        // devices too); that one counts if it holds the key in the QR.
        if (resolved == null && fromQr) resolved = core.deviceManager.deviceIdForFingerprint(scannedFingerprint);
        if (resolved == null) {
            call.reject(LinkErrorCode.UNREACHABLE, "No answer from " + ipListStr + ". Check that both devices are on the same network, then show the QR code again.");
            return;
        }
        if (fromQr && !matchesScannedFingerprint(resolved, scannedFingerprint)) {
            call.reject(LinkErrorCode.REFUSED, "That is not the device in the QR code. Pairing stopped.");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("pin", core.deviceManager.requestPairing(resolved, fromQr ? scannedToken : null));
        ret.put("deviceId", resolved);
        ret.put("verified", fromQr);
        call.resolve(ret);
    }
}
