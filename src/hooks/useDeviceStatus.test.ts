// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { fakeLink } from '../test/fakeLink';
import { useDeviceStatus } from './useDeviceStatus';
import type { PeerMap } from '../state/peerMaps';
import type { PeerDevice } from '../types/peer';

const A = 'phone-aaaaaaaa1';
const B = 'phone-bbbbbbbb2';

function peer(id: string, extra: Partial<PeerDevice> = {}): PeerDevice {
  return { deviceId: id, name: id, trusted: true, connected: true, allowedCapabilities: [], ...extra };
}

function setup(initial: PeerDevice[] = [peer(A), peer(B)]) {
  const addLog = vi.fn();
  const hook = renderHook(() => {
    const [peers, setPeers] = useState<PeerMap>(new Map(initial.map((p) => [p.deviceId, p])));
    return { peers, ...useDeviceStatus(peers, setPeers, addLog) };
  });
  return { addLog, ...hook };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('useDeviceStatus', () => {
  it('folds battery, lock, flashlight, dnd and media packets into the device list', () => {
    const { result } = setup();
    act(() => {
      fakeLink.emit('onBatteryReceived', A, true, 55);
      fakeLink.emit('onLockStateReceived', A, true);
      fakeLink.emit('onFlashlightStateReceived', A, true);
      fakeLink.emit('onDndStateReceived', A, true, false);
      fakeLink.emit('onMprisStateReceived', A, { title: 'Song', artist: 'Band', player: 'music', isPlaying: true });
    });
    expect(result.current.peers.get(A)).toMatchObject({
      battery: { isCharging: true, currentCharge: 55 },
      isLocked: true,
      flashlight: true,
      dnd: { enabled: true, granted: false },
      mprisState: { title: 'Song', artist: 'Band', player: 'music', isPlaying: true },
    });
    expect(result.current.peers.get(B)?.battery).toBeUndefined();
  });

  it('keeps volume sinks and command lists per device', () => {
    const { result } = setup();
    act(() => {
      fakeLink.emit('onSystemVolumeReceived', A, { sinkList: [{ name: 's', description: 'S', volume: 3, muted: false }] });
      fakeLink.emit('onSystemVolumeReceived', B, {});
      fakeLink.emit('onCommandListReceived', A, { backup: { name: 'Backup', command: 'b.sh' } });
    });
    expect(result.current.volumeSinks.get(A)).toHaveLength(1);
    expect(result.current.volumeSinks.get(B)).toEqual([]);
    expect(result.current.peerCommandLists.get(A)).toEqual({ backup: { name: 'Backup', command: 'b.sh' } });
  });

  it('rings locally until stopped, and a stop clears ringing on the right devices', async () => {
    const { result, addLog } = setup([peer(A, { isRinging: true }), peer(B, { isRinging: true })]);
    act(() => fakeLink.emit('onFindMyDeviceTriggered', A));
    expect(result.current.isRingingLocal).toBe(true);
    expect(addLog).toHaveBeenCalledWith('Remote ring alarm triggered by phone-aa');

    act(() => fakeLink.emit('onFindMyDeviceStopped', A));
    expect(result.current.isRingingLocal).toBe(false);
    expect(result.current.peers.get(A)?.isRinging).toBe(false);
    expect(result.current.peers.get(B)?.isRinging).toBe(true);

    // Without a known id, every device stops.
    act(() => fakeLink.emit('onFindMyDeviceStopped', 'unknown'));
    expect(result.current.peers.get(B)?.isRinging).toBe(false);

    act(() => fakeLink.emit('onFindMyDeviceTriggered', A));
    await act(() => result.current.handleLocalStopRinging());
    expect(fakeLink.mock('stopRingingLocal')).toHaveBeenCalled();
    expect(result.current.isRingingLocal).toBe(false);
  });

  it('logs clipboard, lock results and speed-test progress', () => {
    const { addLog } = setup();
    act(() => {
      fakeLink.emit('onClipboardReceived', A);
      fakeLink.emit('onLockResultReceived', A, false);
      fakeLink.emit('onSpeedTestProgress', A, 'upload');
    });
    expect(addLog.mock.calls.map((c) => c[0])).toEqual([
      'Clipboard content synced from phone-aa',
      'Lock command result from phone-aa: success=false',
      '[SpeedTest] Progress from phone-aa: upload',
    ]);
  });

  it('asks again for the state of a connected device that has sent no volume yet, then stops', async () => {
    vi.useFakeTimers();
    const { unmount } = setup([peer(A, { allowedCapabilities: undefined }), peer(B, { allowedCapabilities: ['ring'] })]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(fakeLink.mock('resyncDevices')).toHaveBeenCalledTimes(3);
    unmount();
    expect(fakeLink.listenerCount('onBatteryReceived')).toBe(0);
  });

  it('stops asking once the sinks arrived', async () => {
    vi.useFakeTimers();
    setup([peer(A, { allowedCapabilities: ['systemvolume'] })]);
    act(() => fakeLink.emit('onSystemVolumeReceived', A, { sinkList: [] }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(fakeLink.mock('resyncDevices')).not.toHaveBeenCalled();
  });
});
