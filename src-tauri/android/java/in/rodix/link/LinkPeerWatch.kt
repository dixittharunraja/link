package `in`.rodix.link

/**
 * Hears, from the Rust core, devices connecting and leaving (for the share shortcuts, LinkProcess). Runs on one of
 * the core's blocking threads: a failure is logged here, never thrown back into the core.
 */
class LinkPeerWatch(private val context: android.content.Context) : uniffi.app_lib.PeerWatch {
    override fun onPeer(deviceId: String, connected: Boolean) {
        try {
            LinkProcess.onPeer(context, deviceId, connected)
        } catch (t: Throwable) {
            android.util.Log.e("LinkPeerWatch", "Could not handle a device ${if (connected) "connecting" else "leaving"}", t)
        }
    }
}
