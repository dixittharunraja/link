package `in`.rodix.link

/**
 * Who is connected and paired, answered by the Rust core (which owns the connections): for the share sheet and
 * its shortcuts.
 */
class LinkDeviceManager {
    private fun peer(deviceId: String?): uniffi.app_lib.ConnectedPeer? =
        deviceId?.let { id -> LinkRustCore.connectedDevices().firstOrNull { it.deviceId == id } }

    /** The peer's self-reported device type ("phone", "tv", ...), or null when it is not connected. */
    fun deviceTypeOf(deviceId: String?): String? = peer(deviceId)?.deviceType

    fun hasTrustedPeer(deviceId: String?): Boolean = peer(deviceId)?.trusted == true

    /** Every connected device. */
    fun connectedPeers(): List<uniffi.app_lib.ConnectedPeer> = LinkRustCore.connectedDevices()

    /** Every paired device, as the core lists them. */
    fun paired(): List<uniffi.app_lib.PairedDevice> = LinkRustCore.trustedDevices()

    /** The paired device with this id, or null. */
    fun paired(deviceId: String?): uniffi.app_lib.PairedDevice? = paired().firstOrNull { it.deviceId == deviceId }
}
