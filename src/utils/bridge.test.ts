// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkApi } from '../types/link';

// bridge.ts builds window.link at import time from the platform it finds, so each test sets the platform
// and the native fakes first, then imports a fresh copy of the module.
const native = vi.hoisted(() => {
  type Handler = (event: { payload: unknown }) => void;
  const listeners = new Map<string, Set<Handler>>();
  const state = {
    android: false,
    /** What `invoke` answers; a test replaces it to shape replies or rejections. */
    reply: (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => Promise.resolve(null),
  };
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
  const fire = (event: string, payload: unknown) => listeners.get(event)?.forEach((h) => h({ payload }));
  let nextChannel = 1;
  class Channel<T> {
    readonly id = nextChannel++;
    constructor(readonly onmessage: (data: T) => void) {}
  }
  return { state, invoke, listen, unlisten, fire, listeners, Channel };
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

async function loadBridge(android: boolean): Promise<LinkApi> {
  native.state.android = android;
  vi.resetModules();
  Reflect.deleteProperty(window, 'link');
  const { installBridge } = await import('./bridge');
  return installBridge();
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  native.invoke.mockClear();
  native.listen.mockClear();
  native.unlisten.mockClear();
  native.listeners.clear();
  native.state.reply = () => Promise.resolve(null);
});

afterEach(() => {
  Reflect.deleteProperty(window, 'link');
});

describe('on a desktop', () => {
  it('is chosen when not on Android and passes arguments by name', async () => {
    const api = await loadBridge(false);
    expect(api.isMobile).toBeFalsy();
    await api.connectTo('192.168.1.5:4000');
    expect(native.invoke).toHaveBeenCalledWith('connect_to', { host: '192.168.1.5:4000' });
    await api.setVisibility(true);
    expect(native.invoke).toHaveBeenCalledWith('set_visibility', { enabled: true });
  });

  it('sends null, not undefined, for a pairing request without a QR proof', async () => {
    const api = await loadBridge(false);
    await api.requestPairingByIp('10.0.0.2');
    expect(native.invoke).toHaveBeenLastCalledWith('request_pairing_by_ip', { ip: '10.0.0.2', fingerprint: null, token: null });
    await api.requestPairingByIp('10.0.0.2', { fingerprint: 'ab:cd', token: 't0k' });
    expect(native.invoke).toHaveBeenLastCalledWith('request_pairing_by_ip', { ip: '10.0.0.2', fingerprint: 'ab:cd', token: 't0k' });
  });

  it('turns a command rejection ({code, message}) into a LinkError the caller can act on', async () => {
    native.state.reply = (cmd) => (cmd === 'open_external' ? Promise.reject({ code: 'refused', message: 'URL not allowed' }) : Promise.resolve(null));
    const api = await loadBridge(false);
    await expect(api.openExternal('https://example.invalid/')).rejects.toMatchObject({ name: 'LinkError', code: 'refused', message: 'URL not allowed' });
    expect(native.invoke).toHaveBeenCalledWith('open_external', { target: 'https://example.invalid/' });
  });

  it('defaults an empty discovered-device reply to an empty list', async () => {
    const api = await loadBridge(false);
    await expect(api.getDiscoveredDevices()).resolves.toEqual([]);
  });

  it('maps Tauri events to callbacks and stops listening on unsubscribe', async () => {
    const api = await loadBridge(false);
    const cb = vi.fn();
    const off = api.onDeviceExpired(cb);
    native.fire('device-expired', { deviceId: 'pc-1' });
    expect(cb).toHaveBeenCalledWith('pc-1');
    off();
    await flush();
    expect(native.unlisten).toHaveBeenCalledWith('device-expired');
    native.fire('device-expired', { deviceId: 'pc-2' });
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('fans peer packets out by type and prefix, and tells the core which types are wanted', async () => {
    const api = await loadBridge(false);
    const walkie = vi.fn();
    const ended = vi.fn();
    const offWalkie = api.onWalkieTalkieSignal?.(walkie) ?? (() => {});
    const offEnded = api.onAudioSinkPairedSessionEnded?.(ended) ?? (() => {});
    await flush();

    // One 'peer-packet' listener serves every packet subscription.
    expect(native.listen.mock.calls.filter(([event]) => event === 'peer-packet')).toHaveLength(1);
    const subs = native.invoke.mock.calls.filter(([cmd]) => cmd === 'set_packet_subscriptions');
    expect(subs.at(-1)?.[1]).toEqual({ types: ['link.audiosink.ended', 'link.walkietalkie.*'] });

    native.fire('peer-packet', { deviceId: 'd1', type: 'link.walkietalkie.offer', body: { sdp: { type: 'offer', sdp: 'x' } } });
    native.fire('peer-packet', { deviceId: 'd2', type: 'link.audiosink.ended' });
    native.fire('peer-packet', { deviceId: 'd3', type: 'link.other' });
    expect(walkie).toHaveBeenCalledWith('d1', 'link.walkietalkie.offer', { sdp: { type: 'offer', sdp: 'x' } });
    expect(walkie).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledWith('d2');

    offWalkie();
    native.fire('peer-packet', { deviceId: 'd1', type: 'link.walkietalkie.bye' });
    expect(walkie).toHaveBeenCalledTimes(1);
    offEnded();
  });
});

describe('capability report', () => {
  it('supports reads the features the core reported', async () => {
    native.state.reply = (cmd) => Promise.resolve(cmd === 'app_features' ? ['deviceApps', 'notAFeature'] : null);
    const api = await loadBridge(false);
    expect(api.supports('deviceApps')).toBe(true);
    expect(api.supports('recentPhotos')).toBe(false);
  });

  it('a failing report shows no optional feature, and the page still starts', async () => {
    native.state.reply = (cmd) => (cmd === 'app_features' ? Promise.reject(new Error('no core')) : Promise.resolve(null));
    const api = await loadBridge(true);
    expect(api.supports('deviceApps')).toBe(false);
    expect(api.supports('recentPhotos')).toBe(false);
  });
});

describe('on a phone', () => {
  it('is the same bridge, says it is mobile, and calls the phone commands by name', async () => {
    const api = await loadBridge(true);
    expect(api.isMobile).toBe(true);
    await api.setImmersiveMode(true);
    expect(native.invoke).toHaveBeenCalledWith('set_immersive_mode', { enabled: true });
  });
});
