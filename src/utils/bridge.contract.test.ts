// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkApi } from '../types/link';

// A contract over the whole window.link table rather than single members (bridge.test.ts does those): every
// request reaches the native side, every subscription is wired to an event and can be undone, and every
// payload mapping copes with a reply or event, on both platforms.
const native = vi.hoisted(() => {
  type Handler = (event: { payload: unknown }) => void;
  const listeners = new Map<string, Set<Handler>>();
  const state = { android: false, reply: (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => Promise.resolve({}) };
  const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => state.reply(cmd, args));
  const unlisten = vi.fn();
  const listen = vi.fn((event: string, handler: Handler) => {
    const set = listeners.get(event) ?? new Set<Handler>();
    set.add(handler);
    listeners.set(event, set);
    return Promise.resolve(() => {
      unlisten(event);
      set.delete(handler);
    });
  });
  let nextChannel = 1;
  class Channel<T> {
    readonly id = nextChannel++;
    constructor(readonly onmessage: (data: T) => void) {}
  }
  return { state, invoke, listen, unlisten, listeners, Channel };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, Channel: native.Channel }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen, emit: vi.fn(() => Promise.resolve()) }));
vi.mock('./platform', () => ({
  get IS_ANDROID() {
    return native.state.android;
  },
  IS_TV: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

type Member = (...args: unknown[]) => unknown;

async function loadBridge(android: boolean): Promise<LinkApi> {
  native.state.android = android;
  vi.resetModules();
  Reflect.deleteProperty(window, 'link');
  const { installBridge } = await import('./bridge');
  return installBridge();
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Members that never reach the native side by design. */
const LOCAL_ONLY = new Set(['isMobile', 'supports', 'getPathForFile']);

/** A reply or event payload carrying the fields the mappings read, so each mapping runs its normal path. */
const PAYLOAD = {
  deviceId: 'd1', deviceName: 'Phone', deviceType: 'phone', id: 'x1', connId: 'c1', pin: '1234', reason: 'done',
  message: 'oops', error: null, enabled: true, granted: true, isLocked: false, success: true, isCharging: true,
  currentCharge: 50, filename: 'a.txt', size: 3, name: 'a', path: '/a', token: 't', host: '10.0.0.2', label: 'L',
  remoteAddress: '10.0.0.3', mode: 'presenter', devices: [], entries: [], commands: {}, capabilities: [], files: [],
  listeners: [], apps: [], roots: [], photos: [], paths: [], ok: true, padIndex: 1, status: 'ready', muted: false,
  received: 1, sent: 1, total: 2, fileIndex: 0, fileCount: 1, destPath: '/d', dx: 1, dy: 2, stop: false,
  verificationKey: '123456', newName: 'New', identity: { deviceId: 'd1', deviceName: 'Phone' }, trusted: true,
  transferId: 't1', type: 'link.x', body: {},
};

/** Plausible arguments for any member: strings for ids, numbers where counted, arrays where lists are taken. */
function argsFor(name: string): unknown[] {
  if (/^(joinPortalGuest)$/.test(name)) return ['10.0.0.2:1', [{ name: 'a', path: '/a' }]];
  if (/^setPortalDownloads$/.test(name)) return [[{ name: 'a', localPath: '/a' }]];
  if (/^(expandDroppedPaths)$/.test(name)) return [['/a']];
  if (/^sendJoystickState$/.test(name)) return ['10.0.0.2', 0, 0, 0, 0, 0, 0, 0];
  if (/^setPermissions$/.test(name)) return [{}];
  if (/^setCommand$/.test(name)) return ['k', { name: 'n', command: 'c' }];
  if (/^sendDigitizerEvent$/.test(name)) return ['d1', { x: 0, y: 0 }];
  if (/^(sendRemoteControlSignal|sendRemoteControlInput)$/.test(name)) return ['d1', { type: 'x' }];
  if (/WalkieTalkie.*(Signal|Message)$/.test(name)) return ['d1', 'offer', { sdp: { type: 'offer', sdp: 'x' } }];
  if (/^(fsThumbnail|getPhotoThumbnail)$/.test(name)) return ['d1', '/a.jpg', 3, 4, 256];
  if (/^fsRead$/.test(name)) return ['d1', '/a', 0, 10];
  if (/^vcamNativeConfig$/.test(name)) return [true, false, 1];
  if (/^(openGuestQr|refreshGuestQr|closeGuestQr)$/.test(name)) return [7000];
  return ['d1', 'arg2', 'arg3', 'arg4'];
}

async function exerciseRequests(api: LinkApi) {
  const silent: string[] = [];
  for (const [name, member] of Object.entries(api)) {
    if (typeof member !== 'function' || /^on[A-Z]/.test(name) || LOCAL_ONLY.has(name)) continue;
    const before = native.invoke.mock.calls.length;
    const result = (member as Member)(...argsFor(name));
    if (result instanceof Promise) await result.catch(() => {});
    // Some members reach the native side after an awaited step of their own.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    if (native.invoke.mock.calls.length === before) silent.push(name);
  }
  return silent;
}

// Members each platform answers locally because the feature lives only on the other one. A member missing
// its native call that is not listed here was most likely left unwired.
const DESKTOP_STUBS = new Set([
  'getSystemInsets', 'checkPermissions', 'requestPermissions', 'requestMobilePermission', 'checkNotificationAccess',
  'requestNotificationAccess', 'checkAllFilesAccess', 'requestAllFilesAccess', 'checkDndPermission',
  'requestDndPermission', 'isBatteryOptimizationIgnored', 'requestIgnoreBatteryOptimizations', 'checkAccessibility',
  'requestAccessibility', 'checkOverlayPermission', 'requestOverlayPermission', 'minimizeApp',
  'requestRemoteControlHost', 'requestCameraHost', 'stopRemoteControlHost', 'sendMouseMove', 'sendMouseScroll',
  'sendMouseClick', 'sendMouseDrag', 'sendJoystickHello', 'sendJoystickBye', 'sendJoystickState', 'vibrate',
  'startJoystickHost', 'stopJoystickHost', 'requestShizukuPermission', 'kickJoystickGuest', 'startInputGuestHost',
  'stopInputGuestHost', 'startRemoteMic', 'setRemoteMicMuted', 'kickRemoteMicListener', 'blockRemoteMicListener',
  'acceptRemoteMicGuest', 'rejectRemoteMicGuest', 'blockRemoteMicGuest', 'getRemoteMicListeners', 'endRemoteMic',
  'requestH264Component', 'expandDroppedPaths', 'openAppSettings', 'setImmersiveMode', 'setSystemGestureExclusion',
  'getLocationAccess', 'refreshLocationAccess', 'requestDeviceApps', 'launchDeviceApp', 'takePendingSharedFiles',
]);
const ANDROID_STUBS = new Set([
  'pickCommandFile', 'getCommands', 'setCommand', 'removeCommand', 'sendNotificationReply', 'getPauseMusicEnabled',
  'setPauseMusicEnabled', 'getScreensaverInhibitEnabled', 'setScreensaverInhibitEnabled', 'getOpenAtLogin',
  'setOpenAtLogin', 'getDeviceMountConfig', 'vcamStatus', 'vcamStart', 'vcamStop', 'vcamOpen', 'vcamConnected',
  'vcamLog', 'h264Status', 'h264Install', 'requestH264Component', 'vcamNativeStart', 'vcamNativeStop',
  'vcamNativeStatus', 'vcamNativeConfig', 'cameraPreviewFrame', 'setDeviceMountLetter', 'fsRead', 'fsPickSavePath',
  'fsPickSaveDirectory', 'fsMountDevice', 'fsUnmountDevice', 'expandDroppedPaths', 'kickJoystickGuest',
  'blockJoystickController', 'getAudioSinkDevices', 'switchAudioSinkDevice', 'queryRemoteMicSessions',
  'joinRemoteMicPaired', 'joinRemoteMicGuest', 'leaveRemoteMic', 'getAudioOutputDevices', 'setRemoteMicOutputDevice',
  'setRemoteMicVolume', 'pickPortalSaveDir', 'holdPortalGuest', 'getRecentPhotos', 'getPhotoThumbnail', 'copyPhotoToClipboard',
  'acceptShare', 'rejectShare', 'sendFiles',
]);

function subscribeAll(api: LinkApi) {
  const calls: string[] = [];
  const offs: (() => void)[] = [];
  for (const [name, member] of Object.entries(api)) {
    if (typeof member !== 'function' || !/^on[A-Z]/.test(name)) continue;
    const off = (member as Member)((..._args: unknown[]) => {
      calls.push(name);
    });
    expect(typeof off, `${name} returns an unsubscribe`).toBe('function');
    offs.push(off as () => void);
  }
  return { calls, offs };
}

beforeEach(() => {
  // The generic payload below fails many of the stricter checks on purpose; those drops are reported on the console.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  native.invoke.mockClear();
  native.listen.mockClear();
  native.unlisten.mockClear();
  native.listeners.clear();
  native.state.reply = (cmd) =>
    Promise.resolve(cmd === 'get_connected_devices' ? [{ deviceId: 'd1', ipAddress: '10.0.0.2' }] : { ...PAYLOAD });
});

describe('desktop bridge contract', () => {
  it('sends every request to a Tauri command', async () => {
    const api = await loadBridge(false);
    const silent = await exerciseRequests(api);
    expect(silent.filter((name) => !DESKTOP_STUBS.has(name))).toEqual([]);
    expect(new Set(native.invoke.mock.calls.map(([cmd]) => cmd)).size).toBeGreaterThan(120);
  });

  it('wires every subscription to an event, delivers it, and lets it go', async () => {
    const api = await loadBridge(false);
    const { calls, offs } = subscribeAll(api);
    await flush();
    expect(native.listen).toHaveBeenCalled();

    for (const [event, handlers] of native.listeners) {
      if (event === 'peer-packet') continue;
      for (const handler of [...handlers]) handler({ payload: { ...PAYLOAD } });
    }
    // Peer packets: offer every registered packet type, prefix keys included.
    const reported = native.invoke.mock.calls.filter(([cmd]) => cmd === 'set_packet_subscriptions').at(-1)?.[1] as
      | { types: string[] }
      | undefined;
    for (const key of reported?.types ?? []) {
      const type = key.endsWith('*') ? `${key.slice(0, -1)}offer` : key;
      for (const handler of [...(native.listeners.get('peer-packet') ?? [])]) {
        handler({ payload: { deviceId: 'd1', type, body: { ...PAYLOAD } } });
      }
    }
    expect(new Set(calls).size).toBeGreaterThan(offs.length / 2);

    offs.forEach((off) => off());
    await flush();
    const tauriEvents = native.listen.mock.calls.map(([event]) => event).filter((event) => event !== 'peer-packet');
    expect(native.unlisten.mock.calls.length).toBeGreaterThanOrEqual(new Set(tauriEvents).size);
  });

  it('rejects, rather than throws, when the core refuses', async () => {
    native.state.reply = () => Promise.reject('refused');
    const api = await loadBridge(false);
    let threw = 0;
    for (const [name, member] of Object.entries(api)) {
      if (typeof member !== 'function' || /^on[A-Z]/.test(name) || LOCAL_ONLY.has(name)) continue;
      try {
        const result = (member as Member)(...argsFor(name));
        if (result instanceof Promise) await result.catch(() => {});
      } catch {
        threw++;
      }
    }
    expect(threw).toBe(0);
  });
});

describe('Android bridge contract', () => {
  it('routes every request through link_call by method name', async () => {
    const api = await loadBridge(true);
    const silent = await exerciseRequests(api);
    expect(silent.filter((name) => !ANDROID_STUBS.has(name))).toEqual([]);
    const methods = new Set(
      native.invoke.mock.calls.filter(([cmd]) => cmd === 'link_call').map(([, args]) => (args as { method: string }).method),
    );
    expect(methods.size).toBeGreaterThan(150);
  });

  it('opens a channel per event, maps each message, and removes every channel', async () => {
    const api = await loadBridge(true);
    const { calls, offs } = subscribeAll(api);
    const registers = native.invoke.mock.calls.filter(([cmd]) => cmd === 'link_register_listener');
    expect(registers.length).toBeGreaterThan(50);
    for (const [, args] of registers) {
      const { handler } = args as { handler: InstanceType<typeof native.Channel<unknown>> };
      handler.onmessage({ ...PAYLOAD });
    }
    expect(new Set(calls).size).toBeGreaterThan(offs.length / 2);

    offs.forEach((off) => off());
    const removes = native.invoke.mock.calls.filter(([cmd]) => cmd === 'link_remove_listener');
    expect(removes).toHaveLength(registers.length);
  });
});
