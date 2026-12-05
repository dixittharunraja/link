// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import type { RemoteControlSignal } from '../types/link';

// The camera manager is a module singleton that reads window.link at import, so each test takes a fresh copy
// on top of the shared fake bridge.
async function load() {
  vi.resetModules();
  return import('./cameraManager');
}

/** Lets the promise chains the manager starts (native start, status calls) settle under fake timers. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const signal = (body: RemoteControlSignal, from = 'phone-1') => act(() => fakeLink.emit('onRemoteControlSignal', from, body));
const sent = () => fakeLink.mock('sendRemoteControlSignal').mock.calls.map((c) => [c[0], c[1]] as const);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe('camera preview session', () => {
  it('starts native receiving, then asks the phone for its camera and repeats until an offer arrives', async () => {
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    expect(fakeLink.mock('vcamNativeStart')).toHaveBeenCalledWith('phone-1');
    expect(cameraManager.getSnapshot()).toMatchObject({ deviceId: 'phone-1', phase: 'connecting' });
    expect(sent()).toEqual([['phone-1', { type: 'request', source: 'camera', facing: 'back' }]]);
    await settle(4000);
    expect(sent()).toHaveLength(2);
    fakeLink.mock('vcamNativeStatus').mockResolvedValue({ available: true, offered: true, live: true, error: null });
    await settle(1000);
    expect(cameraManager.getSnapshot().phase).toBe('live');
    await settle(8000);
    expect(sent()).toHaveLength(2);
  });

  it('lists the phone cameras, follows its notices and ignores other phones', async () => {
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    signal({ type: 'cameras', cameras: [{ id: '0', label: 'Back (26mm)' }, { id: '1', label: 'Front' }], current: '0' });
    expect(cameraManager.getSnapshot()).toMatchObject({ currentCamera: '0', hasFront: true });
    signal({ type: 'denied' }, 'someone-else');
    expect(cameraManager.getSnapshot().phase).toBe('connecting');
    signal({ type: 'denied' });
    expect(cameraManager.getSnapshot().phase).toBe('denied');
  });

  it('tells a camera the phone could not start apart from one it did not allow', async () => {
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    signal({ type: 'denied', reason: 'camera-unavailable' });
    expect(cameraManager.getSnapshot().phase).toBe('unavailable');
  });

  it('believes a "stopped" notice only when no fresh offer follows it', async () => {
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    signal({ type: 'stopped' });
    signal({ type: 'webrtc_offer', sdp: 'x' });
    await settle(1600);
    expect(cameraManager.getSnapshot().phase).toBe('connecting');
    await settle(10);
    signal({ type: 'stopped' });
    await settle(1600);
    expect(cameraManager.getSnapshot().phase).toBe('ended');
  });

  it('switches lens, flips and retries on request, and stops the phone camera on release', async () => {
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    cameraManager.selectCamera('2');
    cameraManager.flipCamera();
    expect(sent().slice(1).map((s) => s[1])).toEqual([{ type: 'select-camera', id: '2' }, { type: 'switch-camera' }]);
    expect(cameraManager.getSnapshot().facing).toBe('front');
    cameraManager.retry();
    expect(sent().at(-1)?.[1]).toEqual({ type: 'stop' });
    await settle(700);
    expect(fakeLink.mock('vcamNativeStart')).toHaveBeenCalledTimes(2);
    cameraManager.release('preview');
    await settle(300);
    expect(sent().at(-1)?.[1]).toEqual({ type: 'stop' });
    expect(cameraManager.getSnapshot()).toMatchObject({ deviceId: null, phase: 'idle' });
  });

  it('ends the session and explains when native receiving cannot start', async () => {
    fakeLink.mock('vcamNativeStart').mockRejectedValue('decoder busy');
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    expect(cameraManager.getSnapshot().phase).toBe('ended');
    expect(cameraManager.getSnapshot().virtualError).toBe("The phone's camera could not be received: decoder busy");
  });

  it('asks for the H.264 component, once, when that is why receiving failed', async () => {
    fakeLink.mock('vcamNativeStart').mockRejectedValue('no decoder');
    fakeLink.mock('h264Status').mockResolvedValue({ supported: true, installed: false });
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    expect(cameraManager.getSnapshot().virtualError).toMatch(/H.264/);
    cameraManager.retry();
    await settle(700);
    expect(fakeLink.mock('requestH264Component')).toHaveBeenCalledTimes(1);
  });

  it('restarts when native receiving reports an error, or an offer never turns into a picture', async () => {
    const { cameraManager } = await load();
    cameraManager.acquire('preview', 'phone-1');
    await settle();
    fakeLink.mock('vcamNativeStatus').mockResolvedValueOnce({ available: true, offered: false, live: false, error: 'lost' });
    await settle(1000);
    expect(sent().some(([, b]) => b.type === 'stop')).toBe(true);
    await settle(700);
    fakeLink.mock('vcamNativeStatus').mockResolvedValue({ available: true, offered: true, live: false, error: null });
    const starts = fakeLink.mock('vcamNativeStart').mock.calls.length;
    await settle(14000);
    expect(fakeLink.mock('vcamNativeStart').mock.calls.length).toBeGreaterThan(starts);
  });

  it('feeds React through useCameraManager and passes mirror, fill and zoom to the native side', async () => {
    const { cameraManager, useCameraManager } = await load();
    const { result } = renderHook(() => useCameraManager());
    act(() => cameraManager.acquire('preview', 'phone-1'));
    await settle();
    expect(result.current.deviceId).toBe('phone-1');
    act(() => cameraManager.setConfig({ mirror: true }));
    expect(fakeLink.mock('vcamNativeConfig')).toHaveBeenLastCalledWith(true, false, 1);
    expect(result.current.config.mirror).toBe(true);
  });
});

describe('virtual webcam monitor', () => {
  it('opens the camera for other programs only while a phone is available, and uses it when a program connects', async () => {
    fakeLink.mock('vcamStatus').mockResolvedValue({ supported: true, available: true, registered: true, active: false, connected: false });
    localStorage.setItem('link.vcam.auto', '1');
    const { cameraManager } = await load();
    await cameraManager.init();
    await settle();
    expect(fakeLink.mock('vcamOpen')).not.toHaveBeenCalled();
    cameraManager.setPhones([{ id: 'phone-1', name: 'Pixel' }]);
    await settle();
    expect(fakeLink.mock('vcamOpen')).toHaveBeenCalled();
    fakeLink.mock('vcamConnected').mockResolvedValue(true);
    await settle(1000);
    expect(cameraManager.getSnapshot().appConnected).toBe(true);
    await settle(10);
    expect(fakeLink.mock('vcamNativeStart')).toHaveBeenCalledWith('phone-1');
    // The program goes away: after a while the phone camera is let go.
    fakeLink.mock('vcamConnected').mockResolvedValue(false);
    await settle(8000);
    expect(sent().at(-1)?.[1]).toEqual({ type: 'stop' });
    cameraManager.setPhones([]);
    await settle();
    expect(fakeLink.mock('vcamStop')).toHaveBeenCalled();
  });

  it('turns the switch off when the camera cannot be opened', async () => {
    fakeLink.mock('vcamStatus').mockResolvedValue({ supported: true, available: true, registered: true, active: false, connected: false });
    fakeLink.mock('vcamOpen').mockRejectedValue('not installed');
    localStorage.setItem('link.vcam.auto', '1');
    const { cameraManager } = await load();
    await cameraManager.init();
    cameraManager.setPhones([{ id: 'phone-1', name: 'Pixel' }]);
    await settle();
    expect(cameraManager.getSnapshot()).toMatchObject({ virtualEnabled: false, virtualError: 'not installed' });
  });

  it('retries a pinned phone change while the webcam is in use', async () => {
    const { cameraManager } = await load();
    cameraManager.setPhones([
      { id: 'phone-1', name: 'A' },
      { id: 'phone-2', name: 'B' },
    ]);
    cameraManager.acquire('virtual');
    await settle();
    expect(cameraManager.getSnapshot().deviceId).toBe('phone-1');
    cameraManager.setPreferredPhone('phone-2');
    await settle(800);
    expect(cameraManager.getSnapshot().deviceId).toBe('phone-2');
  });
});
