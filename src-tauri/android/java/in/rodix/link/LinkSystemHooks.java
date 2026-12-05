package in.rodix.link;

// The system callbacks LinkCore registers: broadcast receivers and the torch callback with its thread.
// The core starts once per process (LinkCore.ensureStarted), so each is registered once and kept for the
// life of the process; a second copy would make every event reach peers twice.

final class LinkSystemHooks {
    private static final String TAG = "LinkCore";

    private final LinkCore core;

    LinkSystemHooks(LinkCore core) {
        this.core = core;
    }

    private android.content.Context getContext() {
        return core.appContext();
    }

    /** Registers a receiver for the life of the process. flags33 is the
     *  Context.RECEIVER_EXPORTED/NOT_EXPORTED flag API 33+ asks for, or 0 for system broadcasts,
     *  which are registered not-exported: the system still delivers its own broadcasts to such a
     *  receiver, and no other app can then spoof them. ContextCompat drops the flag below API 33. */
    void registerReceiver(android.content.BroadcastReceiver receiver, android.content.IntentFilter filter, int flags33) {
        int flags = flags33 != 0 ? flags33 : androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED;
        androidx.core.content.ContextCompat.registerReceiver(getContext(), receiver, filter, flags);
    }

    /** Mute and End buttons on the session notification (see
     *  LinkAudioSessions.updateSessionNotification()). Not exported; only this app's PendingIntents
     *  send it. */
    void watchSessionActions() {
        android.content.BroadcastReceiver sessionActionReceiver = new android.content.BroadcastReceiver() {
            @Override
            public void onReceive(android.content.Context context, android.content.Intent intent) {
                core.audioSessions.onSessionAction(intent);
            }
        };
        android.content.IntentFilter sessionFilter = new android.content.IntentFilter();
        sessionFilter.addAction(LinkAudioSessions.ACTION_SESSION_MUTE_TOGGLE);
        sessionFilter.addAction(LinkAudioSessions.ACTION_SESSION_END);
        registerReceiver(sessionActionReceiver, sessionFilter, androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    /**
     * Torch callback: pushes torch changes made outside the app (Quick Settings, other apps) to
     * peers. registerTorchCallback() queries camera hardware synchronously and can block for over a
     * second on some devices, and the core starts on the main thread, so it is registered on a
     * long-lived HandlerThread that also receives the callbacks.
     */
    void watchTorch() {
        final android.os.HandlerThread torchThread = new android.os.HandlerThread("link-torch-callback");
        torchThread.start();
        new android.os.Handler(torchThread.getLooper()).post(() -> {
            android.hardware.camera2.CameraManager cameraManager =
                (android.hardware.camera2.CameraManager) getContext().getSystemService(android.content.Context.CAMERA_SERVICE);
            if (cameraManager == null) return;
            try {
                android.hardware.camera2.CameraManager.TorchCallback callback = new android.hardware.camera2.CameraManager.TorchCallback() {
                    @Override
                    public void onTorchModeChanged(String cameraId, boolean enabled) {
                        LinkFlashlight.setTorchState(enabled);
                        // Find My Device blinks the torch twice a second; peers hear only the
                        // final state once it stops (LinkFindMyDevice.stopRinging).
                        if (LinkFindMyDevice.isRinging()) return;
                        LinkPacket np = LinkFlashlight.createStatusPacket(enabled);
                        core.broadcastToPermittedPeers("flashlight", np);
                    }
                };
                cameraManager.registerTorchCallback(callback, new android.os.Handler(torchThread.getLooper()));
            } catch (Exception e) {
                android.util.Log.e(TAG, "Failed to register torch callback", e);
            }
        });
    }

    /** Pushes interruption-filter (DND) changes made outside the app to peers. */
    void watchDnd() {
        android.content.BroadcastReceiver dndReceiver = new android.content.BroadcastReceiver() {
            @Override
            public void onReceive(android.content.Context context, android.content.Intent intent) {
                // This broadcast fires even without DND access, which reading the state needs.
                if (!LinkDND.isDndGranted(getContext())) return;
                LinkPacket np = LinkDND.createStatusPacket(getContext());
                core.broadcastToPermittedPeers("dnd", np);
            }
        };
        registerReceiver(dndReceiver,
            new android.content.IntentFilter(android.app.NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED), 0);
    }

    /** Pushes every screen lock/unlock to peers, including OS timeouts. */
    void watchLock() {
        android.content.BroadcastReceiver lockReceiver = new android.content.BroadcastReceiver() {
            @Override
            public void onReceive(android.content.Context context, android.content.Intent intent) {
                LinkPacket np = LinkLock.createLockPacket(getContext(), null);
                for (String peerId : core.deviceManager.trustedConnectedDeviceIds()) {
                    core.deviceManager.sendTo(peerId, np);
                }
            }
        };
        android.content.IntentFilter lockFilter = new android.content.IntentFilter();
        lockFilter.addAction(android.content.Intent.ACTION_SCREEN_OFF);
        lockFilter.addAction(android.content.Intent.ACTION_USER_PRESENT);
        registerReceiver(lockReceiver, lockFilter, 0);
    }
}
