// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { nearbyDevices, pairedPeers } from './peerLists';
import { useBackClose } from './useBackClose';
import { BatteryIndicator } from '../BatteryIcon';
import { makePeer, peerMap } from '../../test/peers';
import { handleHardwareBack } from '../../utils/backNav';
import type { DiscoveredDevice } from '../../types/link';

describe('pairedPeers', () => {
  it('keeps only paired devices, online first, then by name in natural order', () => {
    const list = pairedPeers(
      peerMap(
        makePeer({ deviceId: 'a', name: 'phone 10', connected: false }),
        makePeer({ deviceId: 'b', name: 'Phone 9' }),
        makePeer({ deviceId: 'c', name: 'stranger', trusted: false }),
        makePeer({ deviceId: 'd', name: 'alpha' }),
        makePeer({ deviceId: 'e', name: '' }),
      ),
    );
    expect(list.map(([id]) => id)).toEqual(['e', 'd', 'b', 'a']);
  });
});

describe('nearbyDevices', () => {
  it('is empty without discovery', () => {
    expect(nearbyDevices(undefined, new Map())).toEqual([]);
  });

  it('offers strangers only, named by their id when they have no name', () => {
    const discovered = new Map<string, DiscoveredDevice>([
      ['n1', { deviceId: 'n1', deviceName: 'New', deviceType: 'tv', ipAddress: '10.0.0.4' }],
      ['abcdefghij', { deviceId: 'abcdefghij', deviceName: '' }],
      ['p1', { deviceId: 'p1', deviceName: 'Paired' }],
      ['h1', { deviceId: 'h1', deviceName: 'Heard while paired', trusted: true }],
      ['u1', { deviceId: 'u1', deviceName: 'Known but unpaired' }],
    ]);
    const peers = peerMap(makePeer({ deviceId: 'p1' }), makePeer({ deviceId: 'u1', trusted: false }));
    expect(nearbyDevices(discovered, peers)).toEqual([
      ['n1', { name: 'New', deviceType: 'tv', ipAddress: '10.0.0.4' }],
      ['abcdefghij', { name: 'abcdefgh', deviceType: 'phone', ipAddress: undefined }],
      ['u1', { name: 'Known but unpaired', deviceType: 'phone', ipAddress: undefined }],
    ]);
  });
});

describe('useBackClose', () => {
  it('claims Back only while open, calling the latest close', () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = renderHook(({ open, close }) => useBackClose(open, close), {
      initialProps: { open: false, close: first },
    });
    expect(handleHardwareBack()).toBe(false);
    rerender({ open: true, close: first });
    rerender({ open: true, close: latest });
    act(() => {
      expect(handleHardwareBack()).toBe(true);
    });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    rerender({ open: false, close: latest });
    expect(handleHardwareBack()).toBe(false);
  });
});

describe('BatteryIndicator', () => {
  it('reads out the level, and marks a low battery that is not charging', () => {
    const { rerender } = render(<BatteryIndicator level={9.6} />);
    expect(screen.getByRole('img', { name: 'Battery 10%' })).toHaveClass('conn-battery-low');
    rerender(<BatteryIndicator level={9.6} charging />);
    expect(screen.getByRole('img', { name: 'Battery 10%, charging' })).not.toHaveClass('conn-battery-low');
    rerender(<BatteryIndicator level={140} />);
    expect(screen.getByRole('img', { name: 'Battery 100%' })).toBeInTheDocument();
    rerender(<BatteryIndicator level={-5} />);
    // An empty battery draws no fill.
    expect(screen.getByRole('img', { name: 'Battery 0%' }).querySelectorAll('rect')).toHaveLength(1);
  });
});
