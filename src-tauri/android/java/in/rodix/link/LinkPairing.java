package in.rodix.link;

import in.rodix.link.util.LinkQuiet;
import app.tauri.plugin.JSArray;
import app.tauri.plugin.JSObject;

// Identity, pairing and trust: this device's name and visibility, pairing windows and tool QR
// codes, accepting or refusing pairing requests, the blocklist, per-device permissions, and the
// lists of trusted and connected devices with the capabilities each peer sent.
final class LinkPairing extends LinkFeature {
    LinkPairing(LinkCore core) {
        super(core);
    }

    @Override
    void registerPackets(java.util.Map<String, LinkCore.PacketHandler> handlers) {
        handlers.put(LinkCapabilities.PACKET_TYPE_CAPABILITIES, this::handleCapabilitiesPacket);
        handlers.put("link.rename.request", this::handleRenameRequestPacket);
        handlers.put("link.rename", this::handleRenamePacket);
    }

    // Last effective-capabilities list each connected peer sent, cached so a WebView reload can
    // restore gated-plugin visibility via getConnectedDevices without waiting for the peer to
    // resend (mirrors desktop's peer_capabilities in core/host.rs).
    final java.util.Map<String, org.json.JSONArray> peerCapabilities = new java.util.concurrent.ConcurrentHashMap<>();

    private void handleCapabilitiesPacket(String deviceId, LinkPacket packet) {
        // The peer's gated capabilities this device may currently use; the UI shows a section
        // only if its key is in this list.
        JSObject data = new JSObject();
        data.put("deviceId", deviceId);
        org.json.JSONArray caps = packet.body.optJSONArray("capabilities");
        if (caps == null) caps = new org.json.JSONArray();
        android.util.Log.d(TAG, "Received capabilities from " + deviceId + ": " + caps.toString());
        peerCapabilities.put(deviceId, caps); // restored after a WebView reload
        data.put("capabilities", caps);
        notifyListeners("peerCapabilitiesReceived", data);
    }

    private void handleRenameRequestPacket(String deviceId, LinkPacket packet) {
        // A peer asks this device to rename itself. Names are self-owned, so apply it locally and
        // broadcast the result to every connected peer, the requester included (mirrors
        // link.rename.request in core/host.rs). Not feature-gated.
        String requestedName = packet.body.optString("deviceName", null);
        if (requestedName != null) {
            String applied = LinkIdentity.saveDeviceName(getContext(), requestedName);
            try {
                core.myIdentity = LinkIdentity.loadOrCreate(getContext(), LinkCapabilitiesSchema.CAPABILITIES, LinkCapabilitiesSchema.CAPABILITIES);
                if (core.deviceManager != null) {
                    core.deviceManager.updateMyIdentity(core.myIdentity);
                }
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to reload identity after rename request", e);
            }
            JSObject ownData = new JSObject();
            ownData.put("newName", applied);
            notifyListeners("ownDeviceRenamed", ownData);
            try {
                org.json.JSONObject body = new org.json.JSONObject();
                body.put("deviceName", applied);
                LinkPacket renamePacket = new LinkPacket("link.rename", body);
                for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                    core.deviceManager.sendTo(peerId, renamePacket);
                }
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to broadcast rename", e);
            }
        }
    }

    private void handleRenamePacket(String deviceId, LinkPacket packet) {
        // A peer's own name change: update the trust-store alias and the UI without reconnecting.
        String newName = LinkIdentity.filterDeviceName(packet.body.optString("deviceName", ""));
        if (!newName.isEmpty()) {
            LinkTrustStore store = LinkTrustStore.getInstance(getContext());
            store.rename(deviceId, newName);
            if (core.deviceManager != null) {
                core.deviceManager.updatePeerName(deviceId, newName);
            }
            JSObject data = new JSObject();
            data.put("deviceId", deviceId);
            data.put("newName", newName);
            notifyListeners("deviceRenamed", data);
        }
    }

    @LinkMethod
    public void getIdentity(LinkCall call) {
        JSObject data = new JSObject();
        data.put("deviceId", core.myIdentity.deviceId);
        data.put("deviceName", core.myIdentity.deviceName);
        data.put("deviceType", core.myIdentity.deviceType);
        // The same fields the desktop's identity carries (payloads.ts parseLocalIdentity).
        String fingerprint = core.deviceManager != null ? core.deviceManager.fingerprint() : null;
        if (fingerprint != null) data.put("fingerprint", fingerprint);
        data.put("incomingCapabilities", new org.json.JSONArray(java.util.Arrays.asList(core.myIdentity.incomingCapabilities)));
        data.put("outgoingCapabilities", new org.json.JSONArray(java.util.Arrays.asList(core.myIdentity.outgoingCapabilities)));
        if (core.settings != null) data.put("visibility", core.settings.discoveryVisibility);
        java.util.List<String> allIps = LinkLocalAddresses.all();
        data.put("ipAddress", allIps.isEmpty() ? "127.0.0.1" : allIps.get(0));
        JSArray arr = new JSArray();
        for (String ip : allIps) {
            arr.put(ip);
        }
        data.put("ipAddresses", arr);
        call.resolve(data);
    }

    @LinkMethod
    public void getVisibility(LinkCall call) {
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.load();
        JSObject data = new JSObject();
        data.put("enabled", core.settings.discoveryVisibility);
        call.resolve(data);
    }

    @LinkMethod
    public void getRemoteTailscale(LinkCall call) {
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.load();
        JSObject data = new JSObject();
        data.put("enabled", core.settings.remoteTailscale);
        call.resolve(data);
    }

    @LinkMethod
    public void getInternetConnect(LinkCall call) {
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.load();
        JSObject data = new JSObject();
        data.put("enabled", core.settings.internetConnect);
        data.put("server", core.settings.internetServer);
        data.put("defaultServer", LinkInternet.defaultServer());
        call.resolve(data);
    }

    @LinkMethod
    public void setInternetServer(LinkCall call) {
        String server = call.getString("server", "");
        server = server == null ? "" : server.trim();
        if (!in.rodix.link.net.LinkRendezvous.validServer(server)) {
            call.reject("The server address must start with wss://");
            return;
        }
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.saveInternetServer(server);
        if (core.internet != null) core.internet.restart();
        call.resolve();
    }

    @LinkMethod
    public void setInternetConnect(LinkCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.saveInternetConnect(enabled);
        if (core.internet != null) core.internet.restart();
        call.resolve();
    }

    @LinkMethod
    public void setRemoteTailscale(LinkCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.saveRemoteTailscale(enabled);
        // Switching it on while away should connect now rather than at the next retry.
        core.connections.refreshConnections(false);
        call.resolve();
    }

    /** Whether the Tailscale app is connected on this device, which "Use Tailscale when away" needs. */
    @LinkMethod
    public void getTailscaleStatus(LinkCall call) {
        String ip = LinkTailscale.localAddress();
        JSObject data = new JSObject();
        data.put("running", ip != null);
        data.put("ip", ip);
        call.resolve(data);
    }

    @LinkMethod
    public void setVisibility(LinkCall call) {
        boolean enabled = call.getBoolean("enabled", true);
        if (core.settings == null) core.settings = new LinkSettings(getContext());
        core.settings.saveDiscoveryVisibility(enabled);
        // Visibility only controls whether this device broadcasts its identity over UDP; it still
        // listens for and connects to peers that broadcast.
        // Visibility only controls whether this device broadcasts its identity over UDP; it still
        // listens for and connects to peers that broadcast.
        LinkDiscovery.Watcher watcher = core.connections.discoveryWatcher != null ? core.connections.discoveryWatcher : LinkConnections.sDiscoveryWatcher;
        if (watcher != null) {
            watcher.setVisibility(enabled);
        }

        // Disconnect untrusted peers immediately instead of waiting for their discovery entries to
        // expire. Paired devices stay connected.
        if (!enabled && core.deviceManager != null) {
            for (LinkDeviceManager.ConnectedPeerInfo info : core.deviceManager.connectedPeers()) {
                if (!info.trusted) {
                    core.deviceManager.closeConnection(info.identity.deviceId);
                }
            }
        }
        call.resolve();
    }

    /** A tool is showing its QR code: returns the fingerprint and one-time token it carries. */
    @LinkMethod
    public void openGuestQr(LinkCall call) {
        int port = call.getInt("port", 0);
        JSObject ret = new JSObject();
        ret.put("token", LinkGuestAccess.openQr(port));
        ret.put("fingerprint", core.deviceManager.fingerprint());
        call.resolve(ret);
    }

    @LinkMethod
    public void refreshGuestQr(LinkCall call) {
        JSObject ret = new JSObject();
        ret.put("token", LinkGuestAccess.refreshQr(call.getInt("port", 0)));
        call.resolve(ret);
    }

    @LinkMethod
    public void closeGuestQr(LinkCall call) {
        LinkGuestAccess.closeQr(call.getInt("port", 0));
        call.resolve(new JSObject());
    }

    /** A tool's QR code was scanned: the next connection to its addresses verifies the host with it. */
    @LinkMethod
    public void rememberGuestScan(LinkCall call) {
        LinkGuestAccess.rememberScan(call.getString("addresses"), call.getString("fingerprint"), call.getString("token"));
        call.resolve(new JSObject());
    }

    @LinkMethod
    public void openPairingWindow(LinkCall call) {
        JSObject ret = new JSObject();
        ret.put("token", core.deviceManager.openPairingWindow());
        ret.put("fingerprint", core.deviceManager.fingerprint());
        call.resolve(ret);
    }

    @LinkMethod
    public void refreshPairingToken(LinkCall call) {
        JSObject ret = new JSObject();
        ret.put("token", core.deviceManager.refreshPairingToken());
        call.resolve(ret);
    }

    @LinkMethod
    public void closePairingWindow(LinkCall call) {
        core.deviceManager.closePairingWindow();
        call.resolve(new JSObject());
    }

    @LinkMethod
    public void acceptPairing(LinkCall call) {
        core.deviceManager.acceptPairing(call.getString("deviceId"));
        call.resolve();
    }

    @LinkMethod
    public void cancelPairing(LinkCall call) {
        String deviceId = call.getString("deviceId");
        if (core.deviceManager != null && deviceId != null) {
            core.deviceManager.cancelPairing(deviceId);
        }
        call.resolve();
    }

    @LinkMethod
    public void rejectPairing(LinkCall call) {
        String deviceId = call.getString("deviceId");
        core.deviceManager.rejectPairing(deviceId);
        Boolean shouldBlock = call.getBoolean("shouldBlock");
        if (Boolean.TRUE.equals(shouldBlock) && deviceId != null) {
            String deviceName = call.getString("deviceName");
            String label = deviceName != null ? deviceName : (deviceId.length() >= 8 ? deviceId.substring(0, 8) : deviceId);
            // Store the IP too: guest joins of untrusted tools are checked by IP only (see
            // LinkBlocklist.isBlocked).
            String ip = core.deviceManager != null ? core.deviceManager.remoteAddressOf(deviceId) : null;
            LinkBlocklist.add(getContext(), deviceId, label, "device", call.getString("deviceType"), ip);
        }
        call.resolve();
    }

    @LinkMethod
    public void getBlocklist(LinkCall call) {
        // An unreadable list is reported, not answered as empty: "nothing blocked" would be wrong, and the
        // blocklist screen shows the error instead.
        try {
            JSObject ret = new JSObject();
            ret.put("entries", new JSArray(LinkBlocklist.getAll(getContext()).toString()));
            call.resolve(ret);
        } catch (Exception e) {
            android.util.Log.e("LinkPairing", "Could not read the blocklist", e);
            call.reject("Could not read the blocklist: " + e.getMessage());
        }
    }

    @LinkMethod
    public void blockDevice(LinkCall call) {
        String id = call.getString("id");
        String label = call.getString("label");
        String type = call.getString("type");
        if (id != null) {
            // Store the IP too: guest joins of untrusted tools are checked by IP only (see
            // LinkBlocklist.isBlocked).
            String ip = "device".equals(type) && core.deviceManager != null ? core.deviceManager.remoteAddressOf(id) : null;
            LinkBlocklist.add(getContext(), id, label != null ? label : id, type != null ? type : "device", null, ip);
            if ("device".equals(type) && core.deviceManager != null) {
                core.deviceManager.closeConnection(id);
            }
        }
        getBlocklist(call);
    }

    @LinkMethod
    public void unblockDevice(LinkCall call) {
        String id = call.getString("id");
        if (id != null) LinkBlocklist.remove(getContext(), id);
        getBlocklist(call);
    }

    @LinkMethod
    public void unpair(LinkCall call) {
        String deviceId = call.getString("deviceId");
        if (core.deviceManager != null && deviceId != null) {
            // Tells the pool, remembers the removal (so members that are offline now cannot bring the
            // device back), then lets go of it.
            core.deviceManager.unpairFromPool(deviceId);
        }
        call.resolve();
    }

    @LinkMethod
    public void exitPool(LinkCall call) {
        if (core.deviceManager != null) {
            LinkTrustStore store = LinkTrustStore.getInstance(getContext());
            for (LinkTrustStore.TrustedDevice d : store.list()) {
                // Forgotten, not removed: a later pool join brings these devices back.
                core.deviceManager.unpair(d.deviceId, false);
            }
        }
        call.resolve();
    }

    @LinkMethod
    public void getTrustedDevices(LinkCall call) {
        try {
            LinkTrustStore store = LinkTrustStore.getInstance(getContext());
            JSArray arr = new JSArray();
            for (LinkTrustStore.TrustedDevice d : store.list()) {
                JSObject obj = new JSObject();
                obj.put("deviceId", d.deviceId);
                obj.put("deviceName", d.deviceName);
                if (d.lastKnownIp != null) obj.put("lastKnownIp", d.lastKnownIp);
                // The type the device last reported (kept across restarts), not a guess.
                // Unknown until it connects or a pool list names it; the UI then shows a neutral icon.
                String type = LinkShareShortcuts.knownDeviceType(getContext(), core.deviceManager, d.deviceId);
                if (type != null) obj.put("deviceType", type);
                if (d.pairedAt > 0) obj.put("pairedAt", d.pairedAt);
                obj.put("trusted", true);
                obj.put("connected", false);
                arr.put(obj);
            }
            JSObject result = new JSObject();
            result.put("devices", arr);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to list trusted devices: " + e.getMessage());
        }
    }

    // Called on UI mount: a WebView reload clears the UI's state without dropping connections, and
    // sendInitialSync() otherwise only runs on connect. Mirrors desktop's resync_devices command
    // (resync_all() in core/host.rs).
    @LinkMethod
    public void resyncDevices(LinkCall call) {
        if (core.connections.trustedReconnectRunnable != null) {
            new android.os.Handler(android.os.Looper.getMainLooper()).post(core.connections.trustedReconnectRunnable);
        }
        if (core.deviceManager != null) {
            for (String deviceId : core.deviceManager.trustedConnectedDeviceIds()) {
                // Send this device's state to the peer...
                core.sendInitialSync(deviceId);
                // ...and ask for the peer's, so its sections repopulate in one round trip (answered
                // by the peer's 'link.resync.request' handler).
                // Best effort: a peer that is gone resyncs when it next connects.
                LinkQuiet.bestEffort(() -> core.deviceManager.sendTo(deviceId, new LinkPacket("link.resync.request", new org.json.JSONObject())));
            }
        }
        call.resolve();
    }

    // Per-device permissions, stored natively by LinkDevicePermissions.
    @LinkMethod
    public void getPermissions(LinkCall call) {
        // Reported rather than answered as "no permissions", which the UI would show as every switch off;
        // on an error it keeps what it showed before.
        try {
            call.resolve(new JSObject(LinkDevicePermissions.getAll(getContext()).toString()));
        } catch (Exception e) {
            android.util.Log.e("LinkPairing", "Could not read device permissions", e);
            call.reject("Could not read device permissions: " + e.getMessage());
        }
    }

    // Devices whose setup step the user has not answered yet (shown again after a restart).
    @LinkMethod
    public void getPermissionSetupPending(LinkCall call) {
        JSObject result = new JSObject();
        result.put("deviceIds", new org.json.JSONArray(LinkDevicePermissions.setupPending(getContext())));
        call.resolve(result);
    }

    @LinkMethod
    public void completePermissionSetup(LinkCall call) {
        String deviceId = call.getString("deviceId");
        if (deviceId == null) {
            call.reject("deviceId is required");
            return;
        }
        LinkDevicePermissions.completeSetup(getContext(), deviceId);
        call.resolve();
    }

    @LinkMethod
    public void setPermissions(LinkCall call) {
        org.json.JSONObject newPermissions = call.getData();
        org.json.JSONObject oldPermissions = LinkDevicePermissions.getAll(getContext());
        if (!LinkDevicePermissions.setAll(getContext(), newPermissions)) {
            // Nothing changed, so peers are not told; the UI must not show the toggle as saved.
            call.reject("Could not save permissions");
            return;
        }
        // A switch turned off ends what it allowed at once, not at the next request: the screen or
        // camera stream, and the guest sessions and controllers a paired device joined with.
        core.remoteControl.enforcePermissions();
        java.util.Iterator<String> changed = newPermissions.keys();
        while (changed.hasNext()) {
            String deviceId = changed.next();
            LinkInputGuestServer guests = LinkRuntime.get().inputGuestServer;
            if (guests != null) guests.revokeFor(deviceId);
            LinkJoystickServer controllers = LinkRuntime.get().joystickServer;
            if (controllers != null) controllers.revokeFor(deviceId);
        }

        // Send each affected peer its updated capabilities, which alone drive section visibility
        // in its UI. When systemvolume/mpris/flashlight/dnd has just been allowed, also send the
        // current state so the newly shown section is not empty. An unset key counts as allowed,
        // as in LinkDevicePermissions.check(), hence optBoolean(..., true).
        if (core.deviceManager != null) {
            java.util.Iterator<String> keys = newPermissions.keys();
            while (keys.hasNext()) {
                String deviceId = keys.next();
                if (!core.deviceManager.trustedConnectedDeviceIds().contains(deviceId)) continue;
                org.json.JSONObject oldPerm = oldPermissions.optJSONObject(deviceId);
                org.json.JSONObject newPerm = newPermissions.optJSONObject(deviceId);
                if (newPerm == null) continue;

                core.deviceManager.sendTo(deviceId, LinkCapabilities.createCapabilitiesPacket(getContext(), deviceId));

                boolean volumeWasAllowed = oldPerm == null || oldPerm.optBoolean("systemvolume", true);
                boolean volumeNowAllowed = newPerm.optBoolean("systemvolume", true);
                if (volumeNowAllowed && !volumeWasAllowed) {
                    android.media.AudioManager audio = (android.media.AudioManager) getContext().getSystemService(android.content.Context.AUDIO_SERVICE);
                    core.deviceManager.sendTo(deviceId, LinkSystemVolume.createLocalSinksPacket(audio));
                }

                boolean mprisWasAllowed = oldPerm == null || oldPerm.optBoolean("mpris", true);
                boolean mprisNowAllowed = newPerm.optBoolean("mpris", true);
                if (mprisNowAllowed && !mprisWasAllowed) {
                    core.deviceManager.sendTo(deviceId, LinkMpris.createLocalStatePacket(getContext()));
                }

                boolean flashlightWasAllowed = oldPerm == null || oldPerm.optBoolean("flashlight", true);
                boolean flashlightNowAllowed = newPerm.optBoolean("flashlight", true);
                if (flashlightNowAllowed && !flashlightWasAllowed) {
                    core.deviceManager.sendTo(deviceId, LinkFlashlight.createStatusPacket(LinkFlashlight.isTorchOn()));
                }

                boolean dndWasAllowed = oldPerm == null || oldPerm.optBoolean("dnd", true);
                boolean dndNowAllowed = newPerm.optBoolean("dnd", true);
                if (dndNowAllowed && !dndWasAllowed) {
                    core.deviceManager.sendTo(deviceId, LinkDND.createStatusPacket(getContext()));
                }
            }
        }

        call.resolve();
    }

    // Live connection state; getTrustedDevices() always reports connected:false (see
    // LinkDeviceManager.connectedPeers()).
    @LinkMethod
    public void getConnectedDevices(LinkCall call) {
        try {
            JSArray arr = new JSArray();
            if (core.deviceManager != null) {
                LinkTrustStore store = LinkTrustStore.getInstance(getContext());
                for (LinkDeviceManager.ConnectedPeerInfo info : core.deviceManager.connectedPeers()) {
                    JSObject obj = new JSObject();
                    obj.put("deviceId", info.identity.deviceId);
                    LinkTrustStore.TrustedDevice trustedDev = store.get(info.identity.deviceId);
                    String name = (trustedDev != null && trustedDev.deviceName != null) ? trustedDev.deviceName : info.identity.deviceName;
                    obj.put("deviceName", name);
                    String remoteIp = core.deviceManager.remoteAddressOf(info.identity.deviceId);
                    if (remoteIp != null) {
                        obj.put("ipAddress", remoteIp);
                        obj.put("link", LinkTailscale.isRemoteAddr(remoteIp) ? "remote" : "lan");
                    }
                    obj.put("deviceType", info.identity.deviceType);
                    obj.put("incomingCapabilities", new JSArray(info.identity.incomingCapabilities));
                    obj.put("outgoingCapabilities", new JSArray(info.identity.outgoingCapabilities));
                    // Cached capabilities, so a WebView reload restores gated sections immediately.
                    org.json.JSONArray cachedCaps = peerCapabilities.get(info.identity.deviceId);
                    obj.put("allowedCapabilities", cachedCaps != null ? cachedCaps : new org.json.JSONArray());
                    obj.put("trusted", info.trusted);
                    arr.put(obj);
                }
            }
            JSObject result = new JSObject();
            result.put("devices", arr);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to list connected devices: " + e.getMessage());
        }
    }

    @LinkMethod
    public void renameTrustedDevice(LinkCall call) {
        // Names are self-owned, so this asks the peer to rename itself; its "link.rename" reply
        // updates the local trust store (handleRenamePacket). Only works while the peer is
        // connected. Mirrors desktop's rename_trusted_device command.
        String deviceId = call.getString("deviceId");
        String name = call.getString("name");
        if (deviceId == null || name == null) {
            call.reject("Missing deviceId or name");
            return;
        }
        if (core.deviceManager == null || !core.deviceManager.trustedConnectedDeviceIds().contains(deviceId)) {
            call.reject("Device must be connected to be renamed");
            return;
        }
        try {
            org.json.JSONObject body = new org.json.JSONObject();
            body.put("deviceName", name);
            core.deviceManager.sendTo(deviceId, new LinkPacket("link.rename.request", body));
            call.resolve();
        } catch (Exception e) {
            call.reject("Failed to send rename request: " + e.getMessage());
        }
    }

    @LinkMethod
    public void renameDevice(LinkCall call) {
        String newName = call.getString("name");
        String applied = LinkIdentity.saveDeviceName(getContext(), newName);
        try {
            core.myIdentity = LinkIdentity.loadOrCreate(getContext(), LinkCapabilitiesSchema.CAPABILITIES, LinkCapabilitiesSchema.CAPABILITIES);
            if (core.deviceManager != null) {
                core.deviceManager.updateMyIdentity(core.myIdentity);
            }
            if (core.connections.discoveryWatcher != null) {
                core.connections.discoveryWatcher.updateLocalIdentity(core.myIdentity);
            }
            if (LinkConnections.sDiscoveryWatcher != null) {
                LinkConnections.sDiscoveryWatcher.updateLocalIdentity(core.myIdentity);
            }
        } catch (Exception e) {
            android.util.Log.e(TAG, "Failed to reload identity in renameDevice", e);
        }
        // Tell connected peers so their view updates without reconnecting. Not feature-gated.
        if (core.deviceManager != null) {
            try {
                org.json.JSONObject body = new org.json.JSONObject();
                body.put("deviceName", applied);
                LinkPacket renamePacket = new LinkPacket("link.rename", body);
                for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                    core.deviceManager.sendTo(peerId, renamePacket);
                }
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to broadcast own rename", e);
            }
        }
        JSObject data = new JSObject();
        data.put("name", applied);
        call.resolve(data);
    }
}
