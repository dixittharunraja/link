// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { getToasts } from '../utils/toast';
import { useDevices } from './useDevices';
import type { ConnectedDevice } from '../types/link';

const phone: ConnectedDevice = {
  deviceId: 'phone-1234567890',
  deviceName: 'Pixel',
  deviceType: 'phone',
  ipAddress: '192.168.1.20',
  link: 'lan',
  incomingCapabilities: ['ping'],
  outgoingCapabilities: ['battery'],
  trusted: true,
};

function setup() {
  const addLog = vi.fn();
  const hook = renderHook(() => useDevices(addLog));
  return { addLog, ...hook };
}

describe('useDevices', () => {
  it('loads paired devices as offline and marks the connected ones online', async () => {
    fakeLink.mock('getTrustedDevices').mockResolvedValue([
      { deviceId: 'phone-1234567890', deviceName: 'Pixel', lastKnownIp: '10.0.0.2' },
      { deviceId: 'tv-0000000000', deviceName: 'Lounge TV', deviceType: 'tv' },
    ]);
    fakeLink.mock('getConnectedDevices').mockResolvedValue([phone]);
    fakeLink.mock('getPermissions').mockResolvedValue({ 'phone-1234567890': { fileaccess: true } });
    fakeLink.mock('getDiscoveredDevices').mockResolvedValue([{ deviceId: 'stranger', deviceName: 'Laptop' }]);

    const { result } = setup();

    await waitFor(() => expect(result.current.peers.get('phone-1234567890')?.connected).toBe(true));
    const tv = result.current.peers.get('tv-0000000000');
    expect(tv).toMatchObject({ name: 'Lounge TV', trusted: true, connected: false, deviceType: 'tv' });
    expect(result.current.peers.get('phone-1234567890')).toMatchObject({ ipAddress: '192.168.1.20', link: 'lan' });
    expect(result.current.devicePermissions).toEqual({ 'phone-1234567890': { fileaccess: true } });
    expect(result.current.discoveredPeers.has('stranger')).toBe(true);
    expect(fakeLink.mock('resyncDevices')).toHaveBeenCalled();
  });

  it('renames a device heard on the network when it reports a new name', async () => {
    fakeLink.mock('getDiscoveredDevices').mockResolvedValue([{ deviceId: 'stranger', deviceName: 'Laptop' }]);
    const { result } = setup();
    await waitFor(() => expect(result.current.discoveredPeers.has('stranger')).toBe(true));
    act(() => fakeLink.emit('onDeviceRenamed', 'stranger', 'Studio laptop'));
    expect(result.current.discoveredPeers.get('stranger')?.deviceName).toBe('Studio laptop');
  });

  it('shows a toast when the device list cannot be loaded', async () => {
    fakeLink.mock('getTrustedDevices').mockRejectedValue(new Error('store locked'));
    const { addLog } = setup();
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Failed to load trusted devices: store locked'));
    expect(getToasts().some((toast) => toast.kind === 'error' && toast.message.includes('store locked'))).toBe(true);
  });

  it('logs failures of the permission, connected-device and resync requests', async () => {
    fakeLink.mock('getPermissions').mockRejectedValue(new Error('p'));
    fakeLink.mock('getConnectedDevices').mockRejectedValue(new Error('c'));
    fakeLink.mock('resyncDevices').mockRejectedValue(new Error('r'));
    const { addLog } = setup();
    await waitFor(() => {
      expect(addLog).toHaveBeenCalledWith('Failed to fetch permissions: p');
      expect(addLog).toHaveBeenCalledWith('Failed to load connected devices: c');
      expect(addLog).toHaveBeenCalledWith('Failed to resync devices: r');
    });
  });

  it('adds a device on device-connected and keeps its state across a reconnect', async () => {
    const { result, addLog } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onDeviceConnected')).toBe(1));

    act(() => fakeLink.emit('onDeviceConnected', phone, true));
    expect(result.current.peers.get(phone.deviceId)).toMatchObject({ name: 'Pixel', trusted: true, connected: true });
    expect(addLog).toHaveBeenCalledWith('Device connected: Pixel (trusted=true)');

    act(() => result.current.setPeers((prev) => {
      const copy = new Map(prev);
      copy.set(phone.deviceId, { ...prev.get(phone.deviceId)!, battery: { isCharging: true, currentCharge: 80 } });
      return copy;
    }));
    act(() => fakeLink.emit('onDeviceDisconnected', phone.deviceId));
    expect(result.current.peers.get(phone.deviceId)?.connected).toBe(false);

    act(() => fakeLink.emit('onDeviceConnected', { ...phone, ipAddress: undefined }, true));
    expect(result.current.peers.get(phone.deviceId)).toMatchObject({
      connected: true,
      ipAddress: '192.168.1.20',
      battery: { isCharging: true, currentCharge: 80 },
    });
  });

  it('drops an untrusted device when it disconnects', async () => {
    const { result } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onDeviceDisconnected')).toBe(1));
    act(() => fakeLink.emit('onDeviceConnected', { ...phone, trusted: false }, false));
    expect(result.current.peers.get(phone.deviceId)?.connected).toBe(false);
    act(() => fakeLink.emit('onDeviceDisconnected', phone.deviceId));
    expect(result.current.peers.has(phone.deviceId)).toBe(false);
    // An unknown id is ignored.
    act(() => fakeLink.emit('onDeviceDisconnected', 'nobody'));
    expect(result.current.peers.size).toBe(0);
  });

  it('applies capabilities that arrive before the device entry exists', async () => {
    const { result } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onPeerCapabilitiesReceived')).toBe(1));
    act(() => fakeLink.emit('onPeerCapabilitiesReceived', phone.deviceId, ['fileaccess', 'ring']));
    expect(result.current.peers.has(phone.deviceId)).toBe(false);
    act(() => fakeLink.emit('onDeviceConnected', phone, true));
    expect(result.current.peers.get(phone.deviceId)?.allowedCapabilities).toEqual(['fileaccess', 'ring']);
    act(() => fakeLink.emit('onPeerCapabilitiesReceived', phone.deviceId, ['ring']));
    expect(result.current.peers.get(phone.deviceId)?.allowedCapabilities).toEqual(['ring']);
  });

  it('tracks discovery, expiry, address changes, renames and drive mounts', async () => {
    const { result, addLog } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onDeviceDiscovered')).toBe(1));
    act(() => fakeLink.emit('onDeviceConnected', phone, true));

    act(() => fakeLink.emit('onDeviceDiscovered', { deviceId: phone.deviceId, deviceName: 'Pixel', ipAddress: '192.168.1.99' }));
    expect(result.current.discoveredPeers.get(phone.deviceId)?.ipAddress).toBe('192.168.1.99');
    expect(result.current.peers.get(phone.deviceId)?.ipAddress).toBe('192.168.1.99');

    // Same address again leaves the peer map untouched.
    const before = result.current.peers;
    act(() => fakeLink.emit('onDeviceDiscovered', { deviceId: phone.deviceId, deviceName: 'Pixel', ipAddress: '192.168.1.99' }));
    expect(result.current.peers).toBe(before);

    act(() => fakeLink.emit('onDeviceExpired', phone.deviceId));
    expect(result.current.discoveredPeers.has(phone.deviceId)).toBe(false);

    act(() => fakeLink.emit('onDeviceRenamed', phone.deviceId, 'Work phone'));
    expect(result.current.peers.get(phone.deviceId)?.name).toBe('Work phone');

    act(() => fakeLink.emit('onDeviceMountChanged', phone.deviceId, 'L'));
    expect(result.current.peers.get(phone.deviceId)?.driveLetter).toBe('L');
    expect(addLog).toHaveBeenCalledWith('File system mounted for device phone-12 on drive L');
    act(() => fakeLink.emit('onDeviceMountChanged', phone.deviceId, undefined));
    expect(result.current.peers.get(phone.deviceId)?.driveLetter).toBeUndefined();
    expect(addLog).toHaveBeenCalledWith('File system unmounted for device phone-12');

    act(() => fakeLink.emit('onTrustMismatch', phone.deviceId));
    expect(addLog).toHaveBeenCalledWith(expect.stringContaining('Trust Mismatch for phone-12'));
  });

  it('forgets everything about a device once it is unpaired', async () => {
    fakeLink.mock('getPermissions').mockResolvedValue({ [phone.deviceId]: { fileaccess: true }, other: { fileaccess: false } });
    const { result } = setup();
    await waitFor(() => expect(result.current.devicePermissions[phone.deviceId]).toBeDefined());
    act(() => {
      fakeLink.emit('onDeviceConnected', phone, true);
      fakeLink.emit('onDeviceDiscovered', { deviceId: phone.deviceId, deviceName: 'Pixel' });
    });
    act(() => fakeLink.emit('onUnpaired', phone.deviceId));
    expect(result.current.peers.has(phone.deviceId)).toBe(false);
    expect(result.current.discoveredPeers.has(phone.deviceId)).toBe(false);
    expect(result.current.devicePermissions).toEqual({ other: { fileaccess: false } });
  });

  it('refreshes from the trust store when the pool changes', async () => {
    const { result } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onTrustListUpdated')).toBe(1));
    act(() => fakeLink.emit('onDeviceConnected', { ...phone, deviceName: '' }, true));

    fakeLink.mock('getTrustedDevices').mockResolvedValue([
      { deviceId: phone.deviceId, deviceName: 'Pixel (store)', lastKnownIp: '10.0.0.9' },
      { deviceId: 'new-device-xyz', deviceName: 'Tablet' },
    ]);
    fakeLink.mock('getPermissions').mockResolvedValue({ 'new-device-xyz': { lock: true } });
    act(() => fakeLink.emit('onTrustListUpdated'));

    await waitFor(() => expect(result.current.peers.get('new-device-xyz')).toMatchObject({ name: 'Tablet', deviceType: undefined, connected: false }));
    expect(result.current.peers.get(phone.deviceId)).toMatchObject({ name: 'Pixel (store)', ipAddress: '192.168.1.20' });
    await waitFor(() => expect(result.current.devicePermissions).toEqual({ 'new-device-xyz': { lock: true } }));
  });

  it('logs a failed refresh and unsubscribes everything on unmount', async () => {
    const { result, addLog, unmount } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onDeviceConnected')).toBe(1));
    fakeLink.mock('getTrustedDevices').mockRejectedValue('offline');
    act(() => result.current.refreshDevices());
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Failed to refresh trusted devices: offline'));
    unmount();
    expect(fakeLink.listenerCount('onDeviceConnected')).toBe(0);
    expect(fakeLink.listenerCount('onUnpaired')).toBe(0);
  });
});
