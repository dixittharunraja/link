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

describe('desktop bridge (Tauri commands)', () => {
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

describe('Android bridge (plugin calls through link_call)', () => {
  it('is chosen on Android and routes each method by name', async () => {
    const api = await loadBridge(true);
    expect(api.isMobile).toBe(true);
    await api.setVisibility(false);
    expect(native.invoke).toHaveBeenCalledWith('link_call', { method: 'setVisibility', args: { enabled: false } });
  });

  it('splits host:port for connectTo', async () => {
    const api = await loadBridge(true);
    await api.connectTo('192.168.1.5:4000');
    expect(native.invoke).toHaveBeenLastCalledWith('link_call', { method: 'connectTo', args: { host: '192.168.1.5', port: 4000 } });
    await api.connectTo('192.168.1.6');
    expect(native.invoke).toHaveBeenLastCalledWith('link_call', { method: 'connectTo', args: { host: '192.168.1.6', port: undefined } });
  });

  it('unwraps plugin replies into the shapes LinkApi declares', async () => {
    native.state.reply = (_cmd, args) => {
      switch (args?.method) {
        case 'getVisibility':
          return Promise.resolve({ enabled: true });
        case 'getDiscoveredDevices':
          return Promise.resolve({});
        case 'requestPairingByIp':
          return Promise.resolve({ pin: '1234', deviceId: 'pc', verified: 1 });
        default:
          return Promise.resolve(null);
      }
    };
    const api = await loadBridge(true);
    await expect(api.getVisibility()).resolves.toBe(true);
    await expect(api.getDiscoveredDevices()).resolves.toEqual([]);
    await expect(api.requestPairingByIp('10.0.0.2')).resolves.toEqual({ pin: '1234', deviceId: 'pc', verified: true });
  });

  it('turns a string rejection into an Error carrying the same message', async () => {
    native.state.reply = (_cmd, args) =>
      args?.method === 'setPermissions' ? Promise.reject('Could not save permissions') : Promise.resolve(null);
    const api = await loadBridge(true);
    const err = await api.setPermissions({}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('Could not save permissions');
  });

  it('turns a plugin rejection into a LinkError, keeping its code and message', async () => {
    native.state.reply = () => Promise.reject({ code: 'unsupported', message: 'No app can open this' });
    const api = await loadBridge(true);
    await expect(api.getIdentity()).rejects.toMatchObject({ name: 'LinkError', code: 'unsupported', message: 'No app can open this' });
    native.state.reply = () => Promise.reject(new Error('boom'));
    await expect(api.getIdentity()).rejects.toMatchObject({ code: 'other', message: 'boom' });
  });

  it('opens one native channel per event, fans it out, and removes it with the last subscriber', async () => {
    const api = await loadBridge(true);
    const a = vi.fn();
    const b = vi.fn();
    const offA = api.onDeviceExpired(a);
    const offB = api.onDeviceExpired(b);

    const registers = native.invoke.mock.calls.filter(([cmd]) => cmd === 'link_register_listener');
    expect(registers).toHaveLength(1);
    const { event, handler } = registers[0][1] as { event: string; handler: InstanceType<typeof native.Channel<unknown>> };
    expect(event).toBe('deviceExpired');

    handler.onmessage({ deviceId: 'phone-9' });
    expect(a).toHaveBeenCalledWith('phone-9');
    expect(b).toHaveBeenCalledWith('phone-9');

    offA();
    expect(native.invoke.mock.calls.some(([cmd]) => cmd === 'link_remove_listener')).toBe(false);
    handler.onmessage({ deviceId: 'phone-10' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);

    offB();
    expect(native.invoke).toHaveBeenLastCalledWith('link_remove_listener', { event: 'deviceExpired', channelId: handler.id });
  });

  it('swallows a failed listener registration instead of leaving an unhandled rejection', async () => {
    native.state.reply = (cmd) => (cmd === 'link_register_listener' ? Promise.reject('no such event') : Promise.resolve(null));
    const api = await loadBridge(true);
    const off = api.onDeviceExpired(vi.fn());
    await flush();
    off();
    await flush();
    expect(native.invoke).toHaveBeenLastCalledWith('link_remove_listener', expect.objectContaining({ event: 'deviceExpired' }));
  });
});
