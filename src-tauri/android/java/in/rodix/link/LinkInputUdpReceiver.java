package in.rodix.link;

import in.rodix.link.util.LinkExecutors;
import in.rodix.link.security.LinkPolicy;
import in.rodix.link.crypto.LinkInputCrypto;

import app.tauri.plugin.JSObject;

// The receiving side of the UDP input relay (port 1717; core/input_relay.rs on the desktop): opens each
// datagram under the key of a live token, drops replays, works out who sent it (a paired device, an
// admitted guest, a joined controller) and acts only within what that sender may do. Split out of
// LinkInputRelay, which keeps the sending side and the token hand-out.
final class LinkInputUdpReceiver {
    private static final String TAG = LinkFeature.TAG;
    private final LinkInputRelay relay;

    LinkInputUdpReceiver(LinkInputRelay relay) {
        this.relay = relay;
    }

    private android.content.Context context() {
        return relay.getContext();
    }

    // Receiving side: per live token its derived key and replay window, built on first use. The
    // window lives exactly as long as the token: an entry is dropped once its token is no longer
    // live, and tokens are never issued twice, so a window is never reset under a live key.
    private static final class Receiver {
        final LinkInputCrypto.Key key;
        final LinkInputCrypto.ReplayWindow window = new LinkInputCrypto.ReplayWindow();
        Receiver(String token) { key = LinkInputCrypto.derive(token); }
    }
    private static final java.util.Map<String, Receiver> sReceivers = new java.util.concurrent.ConcurrentHashMap<>();

    /** The paired device that was issued this token and is connected from this address, or null. */
    private String pairedSenderFor(String token, String senderIp) {
        if (relay.core.deviceManager == null) return null;
        for (java.util.Map.Entry<String, String> entry : LinkInputRelay.sIssuedInputTokens.entrySet()) {
            String deviceId = entry.getKey();
            if (entry.getValue().equals(token) && relay.core.deviceManager.hasTrustedPeer(deviceId) && senderIp.equals(relay.core.deviceManager.remoteAddressOf(deviceId))) {
                return deviceId;
            }
        }
        return null;
    }

    /** Every token this device would accept datagrams under right now: issued to connected paired
     *  peers, admitted input guests and joined controllers. */
    private java.util.List<String> liveReceiveTokens() {
        java.util.List<String> live = new java.util.ArrayList<>(LinkInputRelay.sIssuedInputTokens.values());
        LinkInputGuestServer guestServer = LinkRuntime.get().inputGuestServer;
        if (guestServer != null) live.addAll(guestServer.liveInputTokens());
        LinkJoystickServer joystickServer = LinkRuntime.get().joystickServer;
        if (joystickServer != null) live.addAll(joystickServer.liveInputTokens());
        return live;
    }

    /** The live receiver whose key id the datagram names, or null. Drops receivers of tokens that
     *  are no longer live, so their windows go with them. */
    private Receiver receiverFor(byte[] keyId) {
        java.util.List<String> live = liveReceiveTokens();
        if (sReceivers.size() > live.size()) sReceivers.keySet().retainAll(new java.util.HashSet<>(live));
        for (String token : live) {
            Receiver receiver = sReceivers.get(token);
            if (receiver == null) {
                receiver = new Receiver(token);
                Receiver raced = sReceivers.putIfAbsent(token, receiver);
                if (raced != null) receiver = raced;
            }
            if (java.security.MessageDigest.isEqual(receiver.key.id, keyId)) return receiver;
        }
        return null;
    }

    private long lastDropLogMs = 0;

    // Refusals are never answered and logged at most every few seconds: a flood must not fill the log.
    private void logDrop(String senderIp, String why) {
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastDropLogMs < 5000) return;
        lastDropLogMs = now;
        android.util.Log.i(TAG, "Dropped UDP input from " + senderIp + ": " + why);
    }

    // Receiving side of the UDP input relay on port 1717 (mirrors desktop's core/input_relay.rs):
    // joystick reports, presenter moves, special keys and digitizer events. A datagram acts only
    // when it opens under the key of a live token (paired peer, admitted input guest or joystick
    // controller), is not a replay, and comes from that session's address.
    void start() {
        LinkExecutors.startLoop("udp-input-listener", () -> {
            try {
                java.net.DatagramSocket socket = new java.net.DatagramSocket(null);
                socket.setReuseAddress(true);
                socket.bind(new java.net.InetSocketAddress(java.net.InetAddress.getByName("0.0.0.0"), 1717));
                LinkInputRelay.sInputUdpSocket = socket;
                android.util.Log.i(TAG, "High-speed UDP Input Relay listening on port 1717");
                byte[] buf = new byte[1024];
                while (LinkInputRelay.sInputUdpSocket != null && !LinkInputRelay.sInputUdpSocket.isClosed()) {
                    java.net.DatagramPacket packet = new java.net.DatagramPacket(buf, buf.length);
                    LinkInputRelay.sInputUdpSocket.receive(packet);
                    // Each datagram is handled on its own, so a malformed one cannot stop the listener.
                    try {
                        handleInputDatagram(packet);
                    } catch (Exception e) {
                        android.util.Log.w(TAG, "Dropped a malformed UDP input line", e);
                    }
                }
            } catch (Exception e) {
                android.util.Log.e(TAG, "UDP Input Relay error", e);
            }
        });
    }

    private void handleInputDatagram(java.net.DatagramPacket packet) throws Exception {
        String senderIp = packet.getAddress().getHostAddress();
        byte[] raw = packet.getData();
        int length = packet.getLength();
        if (packet.getOffset() != 0) {
            raw = java.util.Arrays.copyOfRange(raw, packet.getOffset(), packet.getOffset() + length);
        }
        // The old plaintext "<token> <command>" form fails here: wrong length or first byte.
        byte[] keyId = LinkInputCrypto.keyIdOf(raw, length);
        if (keyId == null) {
            logDrop(senderIp, "not a sealed datagram");
            return;
        }
        Receiver receiver = receiverFor(keyId);
        if (receiver == null) {
            logDrop(senderIp, "unknown key");
            return;
        }
        LinkInputCrypto.Opened opened = LinkInputCrypto.open(receiver.key, raw, length);
        // The window is only touched for a datagram that opened, so forged ones cannot advance it.
        if (opened == null) {
            logDrop(senderIp, "did not open");
            return;
        }
        if (!receiver.window.accept(opened.counter)) {
            logDrop(senderIp, "replayed or too old");
            return;
        }
        String token = receiver.key.token;
        String line = opened.line.trim();

        // Joystick report while this device hosts. The controller joined by address and need not
        // be paired; LinkJoystickServer checks its token and address.
        if (line.startsWith("js ")) {
            LinkJoystickServer joystickServer = LinkRuntime.get().joystickServer;
            String[] parts = line.split(" ");
            if (joystickServer != null && parts.length >= 8) {
                joystickServer.handleUdpJoystickReport(senderIp, token,
                        Integer.parseInt(parts[1]), Integer.parseInt(parts[2]),
                        Integer.parseInt(parts[3]), Integer.parseInt(parts[4]),
                        Integer.parseInt(parts[5]), Integer.parseInt(parts[6]),
                        Integer.parseInt(parts[7]));
            }
            return;
        }

        String senderId = pairedSenderFor(token, senderIp);
        LinkInputGuestServer guestServer = LinkRuntime.get().inputGuestServer;
        String guestMode = senderId == null && guestServer != null ? guestServer.modeForToken(senderIp, token) : null;
        if (senderId == null && guestMode == null) return;
        // A guest may do only what it was admitted for; remote control rides its socket.
        boolean isPresenterAllowed = senderId != null
                ? LinkDevicePermissions.check(context(), senderId, "presenter")
                : "presenter".equals(guestMode);
        boolean isRemoteInputAllowed = senderId != null
                ? LinkDevicePermissions.check(context(), senderId, "remoteinput")
                : "touchpad".equals(guestMode);

        if (line.startsWith("pmove ")) {
            if (!isPresenterAllowed) return;
            String[] parts = line.split(" ");
            double dx = Double.parseDouble(parts[1]);
            double dy = Double.parseDouble(parts[2]);

            if (LinkPresenterOverlay.isPermissionGranted(context())) {
                // System overlay, drawn over whichever app is in the foreground.
                android.util.DisplayMetrics dm = context().getResources().getDisplayMetrics();
                double aspectRatio = (double) dm.widthPixels / dm.heightPixels;
                relay.presenterOverlay.updatePosition(context(), dx, dy, aspectRatio);
            } else {
                // Fallback: the in-app dot (PresenterDotOverlay.tsx), visible only while Link is
                // in the foreground.
                JSObject data = new JSObject();
                data.put("deviceId", senderId != null ? senderId : senderIp);
                data.put("dx", dx);
                data.put("dy", dy);
                relay.notifyListeners("presenterPositionReceived", data);
            }
        } else if (line.equals("pstop")) {
            if (!isPresenterAllowed) return;
            relay.presenterOverlay.hide(true);
            JSObject data = new JSObject();
            data.put("deviceId", senderId != null ? senderId : senderIp);
            data.put("stop", true);
            relay.notifyListeners("presenterPositionReceived", data);
        } else if (line.startsWith("special ")) {
            String[] parts = line.split(" ");
            if (parts.length != 2) return;
            int key = Integer.parseInt(parts[1]);
            if (!LinkPolicy.acceptSpecialKey(key, isPresenterAllowed, isRemoteInputAllowed)) return;
            LinkRemoteInput.injectSpecialKey(context(), key);
        } else if (line.startsWith("dig ")) {
            if (!isRemoteInputAllowed) return;
            String[] parts = line.split(" ");
            int x = Integer.parseInt(parts[1]);
            int y = Integer.parseInt(parts[2]);
            boolean touching = Boolean.parseBoolean(parts[3]);
            relay.injectDigitizerEvent(x, y, touching);
        }
    }
}
