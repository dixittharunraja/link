// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { GUEST_REMOTE_CONTROL_ID } from '../utils/platform';
import { useRemoteSessions } from './useRemoteSessions';
import type { PeerMap } from '../state/peerMaps';

const peers: PeerMap = new Map([
  ['pc-1', { deviceId: 'pc-1', name: 'Desk', ipAddress: '::ffff:192.168.1.50', deviceType: 'desktop', trusted: true }],
  ['stranger', { deviceId: 'stranger', name: 'Laptop', ipAddress: '192.168.1.60', trusted: false }],
]);

const setup = () => renderHook(() => useRemoteSessions(peers));

describe('useRemoteSessions', () => {
  it('opens and closes a remote input overlay', () => {
    const { result } = setup();
    act(() => result.current.openInput('touchpad', 'pc-1'));
    expect(result.current.activeRemoteControlMode).toBe('touchpad');
    expect(result.current.activeRemoteControlDeviceId).toBe('pc-1');
    act(() => result.current.closeInput());
    expect(result.current.activeRemoteControlMode).toBeNull();
    expect(result.current.activeRemoteControlDeviceId).toBeNull();
  });

  it('opens a viewer on a paired device on its main or second screen', () => {
    const { result } = setup();
    act(() => result.current.openViewer('pc-1', true));
    expect(result.current.activeRemoteControlViewerDeviceId).toBe('pc-1');
    expect(result.current.remoteControlSecondScreen).toBe(true);
  });

  it('closes an unpaired viewer when the host ends or loses the session', () => {
    const { result } = setup();
    act(() => result.current.openGuestViewer(false, 'desktop'));
    expect(result.current.activeRemoteControlViewerDeviceId).toBe(GUEST_REMOTE_CONTROL_ID);
    expect(result.current.guestRemoteControlHostType).toBe('desktop');
    act(() => fakeLink.emit('onInputGuestClosed', 'kicked'));
    expect(result.current.activeRemoteControlViewerDeviceId).toBeNull();
    expect(fakeLink.listenerCount('onInputGuestClosed')).toBe(0);

    act(() => result.current.openGuestViewer(true));
    act(() => fakeLink.emit('onInputGuestError', 'lost'));
    expect(result.current.activeRemoteControlViewerDeviceId).toBeNull();
  });

  it('uses the existing connection for a paired device matched by id or address', async () => {
    const { result } = setup();
    await act(() => result.current.handleToolConnect('presenter', 'pc-1'));
    expect(result.current.activeRemoteControlDeviceId).toBe('pc-1');
    expect(result.current.activeRemoteControlHostDeviceType).toBe('desktop');

    for (const target of ['192.168.1.50', 'link:192.168.1.50:1716', 'http://192.168.1.50:8080/x', '192.168.1.50:9']) {
      act(() => result.current.closeInput());
      await act(() => result.current.handleToolConnect('touchpad', target));
      expect(result.current.activeRemoteControlDeviceId).toBe('pc-1');
      expect(result.current.activeRemoteControlMode).toBe('touchpad');
    }
  });

  it('starts a guest session for an unpaired or unknown target', async () => {
    const { result } = setup();
    await act(() => result.current.handleToolConnect('presenter', ' 192.168.1.60 ', 'tv'));
    expect(result.current.activeRemoteControlDeviceId).toBe('192.168.1.60');
    expect(result.current.activeRemoteControlHostDeviceType).toBe('tv');
    await act(() => result.current.handleToolConnect('presenter', '   '));
    expect(result.current.activeRemoteControlDeviceId).toBe('192.168.1.60');
  });

});
