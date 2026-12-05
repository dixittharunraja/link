package in.rodix.link;

// This device's state as paired peers see it: the clipboard and battery watchers, applying a
// clipboard a peer sent, and the full snapshot a peer gets when it connects or its UI reloads
// (sendInitialSync). Split from LinkCore, which only starts and stops these; one instance per plugin.

import app.tauri.plugin.JSObject;

final class LinkLocalState {
    private static final String TAG = "LinkCore";

    private final LinkCore core;
    private LinkClipboard.Watcher clipboardWatcher;
    private volatile long lastKnownClipboardTimestamp = 0;
    private LinkBattery.Watcher batteryWatcher;

    LinkLocalState(LinkCore core) {
        this.core = core;
    }

    private android.content.Context getContext() {
        return core.appContext();
    }

    /** Pushes charge changes to every paired peer. Not started on a TV: it runs on mains power, has no
     *  battery to report, and peers would show a meaningless 100%. */
    void watchBattery() {
        if (!LinkIdentity.isTv(getContext())) {
            batteryWatcher = new LinkBattery.Watcher(getContext(), (isCharging, currentCharge, thresholdEvent) -> {
                for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                    core.deviceManager.sendTo(peerId, LinkBattery.createPacket(isCharging, currentCharge, thresholdEvent));
                }
            });
        }
    }

    void watchClipboard() {
        clipboardWatcher = new LinkClipboard.Watcher(getContext(), new LinkClipboard.Listener() {
            @Override
            public void onLocalTextChange(String content) {
                lastKnownClipboardTimestamp = clipboardWatcher.currentTimestamp();
                if (!LinkCore.isEnabled("Clipboard")) return;
                core.broadcastToPermittedPeers("clipboard", LinkClipboard.createClipboardPacket(content));
            }
        });
    }

    void handleClipboardPacket(String deviceId, LinkPacket packet) {
        if (!LinkCore.isEnabled("Clipboard")) return;
        // The per-device "clipboard" switch covers both directions, as on the PC (core/handlers/clipboard.rs):
        // with it off, this device neither gets this phone's clipboard nor replaces it.
        if (!LinkDevicePermissions.check(getContext(), deviceId, "clipboard")) return;
        if (!LinkClipboard.PACKET_TYPE_CLIPBOARD_FILE.equals(packet.type)) {
            String text = LinkClipboard.extractIncomingText(packet, lastKnownClipboardTimestamp);
            if (text != null) {
                clipboardWatcher.applyRemote(text);
                lastKnownClipboardTimestamp = clipboardWatcher.currentTimestamp();
                // The text itself is never logged: logcat is readable by other tools.
                android.util.Log.i(TAG, "Clipboard received from " + deviceId + " (" + text.length() + " chars)");
                JSObject data = new JSObject();
                data.put("deviceId", deviceId);
                core.emit("clipboardReceived", data);
            }
        }
    }

    void sendInitialSync(String deviceId) {
        if (core.deviceManager == null) return;
        // Fills in defaults for permission keys this device has no entry for yet; existing
        // values are kept.
        LinkDevicePermissions.initializeDeniedPermissionsForNewDevice(getContext(), deviceId);
        // Its setup step is still due: the window asks what this device may do.
        if (LinkDevicePermissions.isSetupPending(getContext(), deviceId)) {
            JSObject setup = new JSObject();
            setup.put("deviceId", deviceId);
            core.emit("permissionSetupNeeded", setup);
        }
        // A paired device is connected: the foreground service holds its Wi-Fi lock, and media
        // changes are watched if notification access was granted since.
        core.media.watchMediaSessions();
        // Capabilities first, so the peer's UI knows which features it may use before any state
        // arrives.
        core.deviceManager.sendTo(deviceId, LinkCapabilities.createCapabilitiesPacket(getContext(), deviceId));
        core.inputRelay.sendInputToken(deviceId);
        // "Last seen": a device allowed to locate this one keeps the newest position it got, so it
        // still has one if this device is later lost and unreachable. Only the remembered fix is
        // sent; GPS is not switched on for it.
        if (LinkDevicePermissions.check(getContext(), deviceId, "location")) {
            LinkLocation.sendLastKnown(getContext(), (packet) -> core.deviceManager.sendTo(deviceId, packet));
        }
        if (LinkDevicePermissions.check(getContext(), deviceId, "mpris")) {
            core.deviceManager.sendTo(deviceId, LinkMpris.createLocalStatePacket(getContext()));
        }

        if (LinkCore.isEnabled("Clipboard") && clipboardWatcher != null && LinkDevicePermissions.canSendClipboardTo(getContext(), deviceId)) {
            core.deviceManager.sendTo(deviceId, LinkClipboard.createConnectPacket(
                    clipboardWatcher.currentContent(), clipboardWatcher.currentTimestamp()));
        }
        if (batteryWatcher != null && batteryWatcher.lastKnownIsCharging() != null) {
            core.deviceManager.sendTo(deviceId, LinkBattery.createPacket(
                    batteryWatcher.lastKnownIsCharging(), batteryWatcher.lastKnownCharge(), 0));
        }
        // Ask for the peer's run-command list; Android has no command executor of its own.
        core.deviceManager.sendTo(deviceId, LinkRunCommand.createRequestListPacket());
        if (LinkDevicePermissions.check(getContext(), deviceId, "systemvolume")) {
            android.media.AudioManager audio = (android.media.AudioManager) getContext().getSystemService(android.content.Context.AUDIO_SERVICE);
            core.deviceManager.sendTo(deviceId, LinkSystemVolume.createLocalSinksPacket(audio));
        }
        if (LinkDevicePermissions.check(getContext(), deviceId, "flashlight")) {
            core.deviceManager.sendTo(deviceId, LinkFlashlight.createStatusPacket(LinkFlashlight.isTorchOn()));
        }
        // DND state is sent even without the OS grant, which only matters for changing it.
        if (LinkDevicePermissions.check(getContext(), deviceId, "dnd")) {
            core.deviceManager.sendTo(deviceId, LinkDND.createStatusPacket(getContext()));
        }
        core.deviceManager.sendTo(deviceId, LinkLock.createLockPacket(getContext(), null));
    }
}
