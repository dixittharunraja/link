import type { PeerDevice } from '../types/peer';
import type { ConnectedDevice } from '../types/link';

/** A paired, online device for component tests; override what the test is about. */
export function makePeer(overrides: Partial<PeerDevice> & { deviceId: string }): PeerDevice {
  return {
    name: overrides.deviceId,
    deviceType: 'phone',
    ipAddress: '192.168.1.20',
    trusted: true,
    connected: true,
    incomingCapabilities: [],
    outgoingCapabilities: [],
    ...overrides,
  };
}

/** A map of peers keyed by id, in the order given. */
export function peerMap(...peers: PeerDevice[]): Map<string, PeerDevice> {
  return new Map(peers.map((p) => [p.deviceId, p]));
}

/** The identity a device-connected event carries. */
export function makeConnected(overrides: Partial<ConnectedDevice> & { deviceId: string }): ConnectedDevice {
  return {
    deviceName: overrides.deviceId,
    deviceType: 'phone',
    ipAddress: '192.168.1.20',
    incomingCapabilities: [],
    outgoingCapabilities: [],
    trusted: true,
    ...overrides,
  };
}
