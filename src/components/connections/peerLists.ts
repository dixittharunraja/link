import type { PeerDevice } from '../../types/peer';
import type { DiscoveredDevice } from '../../types/link';

/** An unpaired device offered for pairing in Nearby devices. */
export interface NearbyDevice {
  name: string;
  deviceType: string;
  ipAddress?: string;
}

/**
 * Paired devices, online first and then by name, so a device keeps its place and does not jump around as
 * others come and go (the map itself is in the order they were first seen).
 */
export function pairedPeers(peers: Map<string, PeerDevice>): Array<[string, PeerDevice]> {
  return Array.from(peers.entries())
    .filter(([, info]) => info.trusted)
    .sort(
      ([, a], [, b]) =>
        Number(!!b.connected) - Number(!!a.connected) ||
        (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }),
    );
}

/** Unpaired devices found by discovery, to offer for pairing. */
export function nearbyDevices(
  discovered: Map<string, DiscoveredDevice> | undefined,
  peers: Map<string, PeerDevice>,
): Array<[string, NearbyDevice]> {
  if (!discovered) return [];
  return (
    Array.from(discovered.entries())
      // Devices heard while paired are marked trusted (a device with visibility off is only announced to
      // paired ones); those are not strangers to offer for pairing.
      .filter(([id, info]) => info.trusted !== true && !peers.get(id)?.trusted)
      .map(([id, info]): [string, NearbyDevice] => [
        id,
        { name: info.deviceName || id.slice(0, 8), deviceType: info.deviceType || 'phone', ipAddress: info.ipAddress },
      ])
  );
}
