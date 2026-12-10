package `in`.rodix.link

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The phone's side of the core's network (platform::Network). The core asks for the Wi-Fi multicast lock only
 * while it must hear other devices' broadcasts (some chipsets drop them without it, and holding it keeps the
 * radio waking for every broadcast), and is told when the network changes, so a phone that moved to another
 * Wi-Fi redials at once rather than when something else wakes the core.
 */
class LinkNetwork(context: Context) : uniffi.app_lib.Network {
    private val app = context.applicationContext
    private val lock: WifiManager.MulticastLock? = try {
        (app.getSystemService(Context.WIFI_SERVICE) as WifiManager?)
            ?.createMulticastLock("link-discovery")
            ?.apply { setReferenceCounted(false) }
    } catch (t: Throwable) {
        android.util.Log.w(TAG, "No multicast lock on this device", t)
        null
    }

    override fun setMulticast(wanted: Boolean) {
        // Called from the core's threads: a failure is logged, never thrown back into Rust.
        try {
            val held = lock ?: return
            if (wanted && !held.isHeld) held.acquire() else if (!wanted && held.isHeld) held.release()
        } catch (t: Throwable) {
            android.util.Log.e(TAG, "Could not change the multicast lock", t)
        }
    }

    companion object {
        private const val TAG = "LinkNetwork"
        private val watching = AtomicBoolean(false)

        /** Tells the core about every network change, once per process. */
        @JvmStatic
        fun watch(context: Context) {
            if (!watching.compareAndSet(false, true)) return
            val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager? ?: return
            val changed = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = tell(switched = true)
                override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = tell(switched = false)
                override fun onLost(network: Network) = tell(switched = true)
            }
            try {
                cm.registerDefaultNetworkCallback(changed)
            } catch (t: Throwable) {
                android.util.Log.w(TAG, "Could not watch the default network", t)
            }
            // Wi-Fi without internet (a LAN-only router, a PC's hotspot) never becomes the default network, but
            // paired devices are on exactly such networks, so Wi-Fi and Ethernet are watched for themselves too.
            val lan = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = tell(switched = true)
                override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = tell(switched = false)
                override fun onLost(network: Network) = tell(switched = true)
            }
            try {
                val request = NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build()
                cm.registerNetworkCallback(request, lan)
            } catch (t: Throwable) {
                android.util.Log.w(TAG, "Could not watch Wi-Fi networks", t)
            }
        }

        private fun tell(switched: Boolean) {
            try {
                uniffi.app_lib.networkChanged(switched)
            } catch (t: Throwable) {
                android.util.Log.e(TAG, "Could not tell the core the network changed", t)
            }
        }
    }
}
