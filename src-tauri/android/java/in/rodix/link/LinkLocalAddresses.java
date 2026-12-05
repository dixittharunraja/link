package in.rodix.link;

// This device's own IPv4 addresses: the ones shown in the pairing and tool QR codes (Wi-Fi and
// hotspot first), the sorted list compared to notice a network change, and the /24 neighbours the
// subnet sweep probes. Split out of LinkConnections.
final class LinkLocalAddresses {
    private LinkLocalAddresses() {}

    // AOSP's default Wi-Fi hotspot subnet. Preferred so that a PC joined to this phone's hotspot
    // is not given the phone's address on another Wi-Fi network, which it cannot reach.
    private static final String ANDROID_HOTSPOT_SUBNET_PREFIX = "192.168.43.";

    /** Lower = prioritized as primary display / default bind.
     *  Tier 0: Physical Wi-Fi / WLAN adapters
     *  Tier 1: Hotspot / Tethering subnets
     *  Tier 2: Other LAN interfaces */
    private static int localIpPriority(String address, String ifaceNameLower) {
        if (ifaceNameLower.contains("wlan") || ifaceNameLower.contains("wifi") || ifaceNameLower.contains("eth")) return 0;
        if (address.startsWith(ANDROID_HOTSPOT_SUBNET_PREFIX)) return 1;
        return 2;
    }

    static java.util.List<String> all() {
        java.util.List<String> ips = new java.util.ArrayList<>();
        try {
            java.util.List<java.net.NetworkInterface> interfaces = java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces());
            for (java.net.NetworkInterface intf : interfaces) {
                if (intf.isLoopback() || !intf.isUp()) continue;
                String lowerName = intf.getName() == null ? "" : intf.getName().toLowerCase(java.util.Locale.ROOT);
                for (java.net.InetAddress addr : java.util.Collections.list(intf.getInetAddresses())) {
                    if (addr.isLoopbackAddress() || !(addr instanceof java.net.Inet4Address)) continue;
                    String ip = addr.getHostAddress();
                    if (ip != null && !ip.isEmpty() && !ips.contains(ip)) {
                        if (localIpPriority(ip, lowerName) <= 1) {
                            ips.add(0, ip); // high-priority wifi/hotspot first
                        } else {
                            ips.add(ip);
                        }
                    }
                }
            }
        } catch (Exception ex) {
            android.util.Log.e("LinkLocalAddresses", "Error getting all IP addresses", ex);
        }
        if (ips.isEmpty()) {
            ips.add("127.0.0.1");
        }
        return ips;
    }


    /** This device's IPv4 addresses, sorted, to notice a network change. */
    static java.util.List<String> sorted() {
        java.util.List<String> ips = new java.util.ArrayList<>();
        try {
            java.util.List<java.net.NetworkInterface> interfaces = java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces());
            for (java.net.NetworkInterface intf : interfaces) {
                if (intf.isLoopback() || !intf.isUp()) continue;
                for (java.net.InterfaceAddress addr : intf.getInterfaceAddresses()) {
                    java.net.InetAddress ip = addr.getAddress();
                    if (ip instanceof java.net.Inet4Address) {
                        ips.add(ip.getHostAddress());
                    }
                }
            }
        } catch (Exception ignored) {
            // Interfaces unreadable: report no local addresses rather than fail the caller.
        }
        java.util.Collections.sort(ips);
        return ips;
    }

    /** Every other address in each /24 this device is on: what the subnet sweep probes. */
    static java.util.List<String> subnetPeers() {
        java.util.List<String> ips = new java.util.ArrayList<>();
        try {
            java.util.List<java.net.NetworkInterface> interfaces = java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces());
            for (java.net.NetworkInterface intf : interfaces) {
                if (intf.isLoopback() || !intf.isUp()) continue;
                for (java.net.InterfaceAddress addr : intf.getInterfaceAddresses()) {
                    java.net.InetAddress ip = addr.getAddress();
                    if (ip instanceof java.net.Inet4Address) {
                        short prefixLen = addr.getNetworkPrefixLength();
                        if (prefixLen == 24) { // /24 Class C subnet
                            String ipStr = ip.getHostAddress();
                            String[] parts = ipStr.split("\\.");
                            if (parts.length == 4) {
                                String prefix = parts[0] + "." + parts[1] + "." + parts[2];
                                int myLastOctet = Integer.parseInt(parts[3]);
                                for (int i = 1; i <= 254; i++) {
                                    if (i != myLastOctet) {
                                        ips.add(prefix + "." + i);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Interfaces unreadable: report no local subnets rather than fail the caller.
        }
        return ips;
    }

    // Prefers the Wi-Fi / hotspot interface so the link works for the person next to you.
    /** The address shown for the browser portal: the Wi-Fi or hotspot interface first, so the link
     *  works for the person next to you; null when there is no local network address. */
    static String portalAddress() {
        String fallback = null;
        try {
            java.util.Enumeration<java.net.NetworkInterface> interfaces = java.net.NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                java.net.NetworkInterface nif = interfaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName();
                java.util.Enumeration<java.net.InetAddress> addresses = nif.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    java.net.InetAddress address = addresses.nextElement();
                    if (!(address instanceof java.net.Inet4Address) || !address.isSiteLocalAddress()) continue;
                    if (name.startsWith("wlan") || name.startsWith("ap") || name.startsWith("swlan")) return address.getHostAddress();
                    if (fallback == null) fallback = address.getHostAddress();
                }
            }
        } catch (Exception e) {
            android.util.Log.w("LinkLocalAddresses", "Could not read the local address", e);
        }
        return fallback;
    }
}
