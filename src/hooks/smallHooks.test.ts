// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { fakeLink } from '../test/fakeLink';
import { useFilesDevice } from './useFilesDevice';
import { useSharedFiles } from './useSharedFiles';
import { usePresenterDot } from './usePresenterDot';
import { useH264Prompt } from './useH264Prompt';
import { useGlobalTouchTracking } from './useGlobalTouchTracking';
import { useRemoteControlHost } from './useRemoteControlHost';
import { useModal } from './useModal';
import { useTheme } from './useTheme';
import { useVirtualCamera } from './useVirtualCamera';
import { cameraManager } from '../utils/cameraManager';
import { mutatePeer, replacePeer, withEntry, withoutKey, type PeerMap } from '../state/peerMaps';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { PeerDevice } from '../types/peer';

const platform = vi.hoisted(() => ({ android: false, tv: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  get IS_TV() {
    return platform.tv;
  },
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));


afterEach(() => {
  platform.android = false;
  platform.tv = false;
  vi.useRealTimers();
});

const peer = (id: string, extra: Partial<PeerDevice> = {}): PeerDevice => ({ deviceId: id, name: id, trusted: true, connected: true, ...extra });

describe('peerMaps', () => {
  it('returns new maps and leaves the previous one alone', () => {
    const prev: PeerMap = new Map([['a', peer('a')]]);
    const mutated = mutatePeer(prev, 'a', (p) => { p.isRinging = true; });
    expect(mutated).not.toBe(prev);
    expect(mutated.get('a')?.isRinging).toBe(true);
    expect(mutatePeer(prev, 'missing', () => { throw new Error('not called'); }).size).toBe(1);

    const replaced = replacePeer(prev, 'a', (p) => ({ ...p, name: 'Renamed' }));
    expect(replaced.get('a')?.name).toBe('Renamed');
    expect(replaced.get('a')).not.toBe(prev.get('a'));
    expect(replacePeer(prev, 'missing', (p) => p).has('missing')).toBe(false);

    expect(withEntry(prev, 'b', peer('b')).size).toBe(2);
    expect(withoutKey(prev, 'a').size).toBe(0);
    expect(prev.size).toBe(1);
  });
});

describe('useFilesDevice', () => {
  it('picks the first eligible device and falls back when the current one loses access', () => {
    const initial: PeerMap = new Map([
      ['offline', peer('offline', { connected: false })],
      ['denied', peer('denied', { allowedCapabilities: ['ring'] })],
      ['a', peer('a', { allowedCapabilities: ['fileaccess'] })],
      ['b', peer('b')],
    ]);
    const { result, rerender } = renderHook(({ peers }) => useFilesDevice(peers), { initialProps: { peers: initial } });
    expect(result.current.filesSelectedDeviceId).toBe('a');

    act(() => result.current.setFilesSelectedDeviceId('b'));
    rerender({ peers: new Map(initial) });
    expect(result.current.filesSelectedDeviceId).toBe('b');

    rerender({ peers: new Map([['a', peer('a')], ['b', peer('b', { connected: false })]]) });
    expect(result.current.filesSelectedDeviceId).toBe('a');

    rerender({ peers: new Map() });
    expect(result.current.filesSelectedDeviceId).toBeNull();
  });
});

describe('useSharedFiles', () => {
  it('opens the Tools tab with files shared from another app, now and later', async () => {
    platform.android = true;
    fakeLink.mock('takePendingSharedFiles').mockResolvedValueOnce(['content://a']).mockResolvedValueOnce([]).mockResolvedValueOnce(['content://b']);
    const openTools = vi.fn();
    const { result } = renderHook(() => useSharedFiles(openTools));
    await waitFor(() => expect(result.current.sharedFiles).toEqual(['content://a']));
    expect(openTools).toHaveBeenCalledWith('tools');

    act(() => fakeLink.emit('onSharedFiles'));
    await waitFor(() => expect(fakeLink.mock('takePendingSharedFiles')).toHaveBeenCalledTimes(2));
    expect(openTools).toHaveBeenCalledTimes(1);
    act(() => fakeLink.emit('onSharedFiles'));
    await waitFor(() => expect(result.current.sharedFiles).toEqual(['content://b']));
  });

  it('does nothing on the desktop', () => {
    renderHook(() => useSharedFiles(vi.fn()));
    expect(fakeLink.mock('takePendingSharedFiles')).not.toHaveBeenCalled();
  });
});

describe('usePresenterDot', () => {
  it('follows the first device that moves the dot and clears on stop', () => {
    const { result } = renderHook(() => usePresenterDot());
    const handler = vi.fn();
    result.current.presenterMoveHandlerRef.current = handler;
    act(() => fakeLink.emit('onPresenterPositionReceived', 'phone-1', 1, 2, false));
    act(() => fakeLink.emit('onPresenterPositionReceived', 'phone-2', 3, 4, false));
    expect(result.current.presenterDotSourceDeviceId).toBe('phone-1');
    expect(handler).toHaveBeenLastCalledWith(3, 4, false);
    act(() => fakeLink.emit('onPresenterPositionReceived', 'phone-1', 0, 0, true));
    expect(result.current.presenterDotSourceDeviceId).toBeNull();
    expect(handler).toHaveBeenLastCalledWith(0, 0, true);
  });
});

describe('useModal', () => {
  it('shows an info dialog that closes itself', () => {
    const { result } = renderHook(() => useModal());
    act(() => result.current.showInfo('Title', 'Body'));
    expect(result.current.activeModal).toMatchObject({ type: 'info', title: 'Title', message: 'Body', confirmLabel: 'OK' });
    act(() => result.current.activeModal?.onConfirm?.());
    expect(result.current.activeModal).toBeNull();
    act(() => result.current.showInfo('T', 'B', 'Got it'));
    expect(result.current.activeModal?.confirmLabel).toBe('Got it');
  });
});

describe('useTheme', () => {
  it('applies the saved theme and saves a new one', () => {
    localStorage.setItem('link-theme', 'dark');
    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    act(() => result.current.handleThemeToggle('light'));
    expect(result.current.theme).toBe('light');
    expect(localStorage.getItem('link-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('follows the system theme while "system" is chosen', () => {
    let dark = true;
    let onChange: (() => void) | null = null;
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: dark,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => { onChange = cb as () => void; },
      removeEventListener: () => { onChange = null; },
      dispatchEvent: () => false,
    }));
    const { result, unmount } = renderHook(() => useTheme());
    expect(result.current.theme).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    act(() => result.current.handleThemeToggle('system'));
    dark = false;
    act(() => onChange?.());
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    act(() => result.current.handleThemeToggle('dark'));
    dark = true;
    act(() => onChange?.());
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    unmount();
    expect(onChange).toBeNull();
  });

  it('falls back to the old listener API', () => {
    const addListener = vi.fn();
    const removeListener = vi.fn();
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: false, media: query, onchange: null, addListener, removeListener, dispatchEvent: () => false,
    }) as unknown as MediaQueryList);
    const { unmount } = renderHook(() => useTheme());
    expect(addListener).toHaveBeenCalled();
    unmount();
    expect(removeListener).toHaveBeenCalled();
  });
});

describe('useH264Prompt', () => {
  function setup() {
    const addLog = vi.fn();
    const showInfo = vi.fn();
    const hook = renderHook(() => {
      const [modal, setModal] = useState<ModalDialogProps | null>(null);
      useH264Prompt(addLog, setModal, showInfo);
      return modal;
    });
    return { addLog, showInfo, ...hook };
  }

  it('asks before downloading, and reports the result', async () => {
    const { result, showInfo } = setup();
    act(() => fakeLink.emit('onH264ComponentNeeded', 'camera'));
    expect(result.current?.message).toContain("phone's camera");
    await act(async () => {
      await result.current?.onConfirm?.();
    });
    expect(fakeLink.mock('h264Install')).toHaveBeenCalled();
    expect(showInfo).toHaveBeenCalledWith('Video component installed', expect.any(String));
    expect(result.current).toBeNull();

    fakeLink.mock('h264Install').mockRejectedValueOnce(new Error('checksum mismatch'));
    act(() => fakeLink.emit('onH264ComponentNeeded', 'screen'));
    expect(result.current?.message).toContain('share this PC');
    await act(async () => {
      await result.current?.onConfirm?.();
    });
    expect(showInfo).toHaveBeenCalledWith('Download failed', 'checksum mismatch');
  });

  it('closes on Not now, and is off on Android', () => {
    const { result, unmount } = setup();
    act(() => fakeLink.emit('onH264ComponentNeeded', 'screen'));
    act(() => result.current?.onCancel?.());
    expect(result.current).toBeNull();
    unmount();
    platform.android = true;
    setup();
    expect(fakeLink.listenerCount('onH264ComponentNeeded')).toBe(0);
  });
});

describe('useGlobalTouchTracking', () => {
  const touch = (type: string, identifier: number, x = 0, y = 0) => {
    const event = new Event(type) as TouchEvent;
    Object.defineProperty(event, 'changedTouches', { value: [{ identifier, clientX: x, clientY: y }] });
    window.dispatchEvent(event);
  };

  it('follows only the tracked finger and resets when it lifts', () => {
    const update = vi.fn();
    const reset = vi.fn();
    const { result } = renderHook(() => {
      const ref = useRef<number | null>(null);
      useGlobalTouchTracking(ref, update, reset);
      return ref;
    });
    touch('touchmove', 1, 5, 5);
    expect(update).not.toHaveBeenCalled();
    result.current.current = 7;
    touch('touchmove', 1, 5, 5);
    touch('touchmove', 7, 10, 20);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(10, 20);
    touch('touchend', 1);
    expect(reset).not.toHaveBeenCalled();
    touch('touchcancel', 7);
    expect(reset).toHaveBeenCalledTimes(1);
    result.current.current = null;
    touch('touchend', 7);
    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe('useRemoteControlHost', () => {
  it('ignores requests on the desktop', async () => {
    renderHook(() => useRemoteControlHost());
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    expect(fakeLink.mock('requestRemoteControlHost')).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('asks for screen consent on a phone and tells the viewer when it was denied', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fakeLink.setMobile(true);
    fakeLink.mock('requestRemoteControlHost').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderHook(() => useRemoteControlHost());
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    expect(fakeLink.mock('requestRemoteControlHost')).toHaveBeenCalledWith('pc');
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenCalledWith('pc', { type: 'denied' });

    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenCalledTimes(1);

    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'stop' }));
    expect(fakeLink.mock('stopRemoteControlHost')).toHaveBeenCalled();
  });

  it('ignores a duplicate request while the consent dialog is up, and gives up after a timeout', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fakeLink.setMobile(true);
    fakeLink.mock('requestRemoteControlHost').mockReturnValue(new Promise<boolean>(() => {}));
    renderHook(() => useRemoteControlHost());
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    expect(fakeLink.mock('requestRemoteControlHost')).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenCalledWith('pc', { type: 'denied' });
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    expect(fakeLink.mock('requestRemoteControlHost')).toHaveBeenCalledTimes(2);
  });

  it('denies a failed consent request, and camera requests by the device permission', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fakeLink.setMobile(true);
    fakeLink.mock('requestRemoteControlHost').mockRejectedValueOnce(new Error('no activity'));
    renderHook(() => useRemoteControlHost());
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request' }));
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenLastCalledWith('pc', { type: 'denied' });

    fakeLink.mock('requestCameraHost').mockResolvedValueOnce(false);
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request', source: 'camera', facing: 'front' }));
    expect(fakeLink.mock('requestCameraHost')).toHaveBeenCalledWith('pc', 'front');
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenLastCalledWith('pc', { type: 'denied', reason: 'camera' });

    fakeLink.mock('requestCameraHost').mockRejectedValueOnce(new Error('camera busy'));
    await act(async () => fakeLink.emit('onRemoteControlSignal', 'pc', { type: 'request', source: 'camera' }));
    expect(fakeLink.mock('requestCameraHost')).toHaveBeenLastCalledWith('pc', 'back');
    // Allowed but not started (Android refuses the camera service in the background): the PC says why.
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenLastCalledWith('pc', { type: 'denied', reason: 'camera-unavailable' });
    expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenCalledTimes(3);
  });
});

describe('useVirtualCamera', () => {
  const spyCamera = () => ({
    init: vi.spyOn(cameraManager, 'init').mockResolvedValue(undefined),
    setPhones: vi.spyOn(cameraManager, 'setPhones').mockImplementation(() => {}),
  });

  it('tells the camera manager which connected phones allow it', async () => {
    const camera = spyCamera();
    const peers: PeerMap = new Map([
      ['p1', peer('p1', { deviceType: 'phone', allowedCapabilities: ['camera'] })],
      ['p2', peer('p2', { deviceType: 'phone', name: '', allowedCapabilities: ['camera'] })],
      ['p3', peer('p3', { deviceType: 'phone', allowedCapabilities: [] })],
      ['pc', peer('pc', { deviceType: 'desktop', allowedCapabilities: ['camera'] })],
    ]);
    renderHook(() => useVirtualCamera(peers));
    await waitFor(() => expect(camera.setPhones).toHaveBeenCalledWith([{ id: 'p1', name: 'p1' }, { id: 'p2', name: 'Phone' }]));
    expect(camera.init).toHaveBeenCalled();
  });

  it('does nothing on Android', async () => {
    const camera = spyCamera();
    platform.android = true;
    renderHook(() => useVirtualCamera(new Map()));
    await Promise.resolve();
    expect(camera.init).not.toHaveBeenCalled();
    expect(camera.setPhones).not.toHaveBeenCalled();
  });
});
