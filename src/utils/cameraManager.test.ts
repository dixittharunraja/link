// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkApi } from '../types/link';
import { installLink } from '../test/mockLink';

// cameraManager reads window.link once at import and restores its settings from localStorage in its
// constructor, so each test installs the bridge stand-in and storage first and imports a fresh copy.
async function load(api: Partial<LinkApi> = {}) {
  vi.resetModules();
  installLink({ vcamLog: vi.fn(() => Promise.resolve()), ...api });
  const { cameraManager } = await import('./cameraManager');
  return cameraManager;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(window, 'link');
});

describe('cameraManager settings', () => {
  it('starts idle with the default look', async () => {
    const cm = await load();
    const snap = cm.getSnapshot();
    expect(snap.phase).toBe('idle');
    expect(snap.config).toEqual({ mirror: false, fill: false, zoom: 1, front: false });
    expect(snap.cameraName).toBe('Link Virtual Camera');
  });

  it('restores the saved look and ignores a corrupt one', async () => {
    localStorage.setItem('link.vcam.config', JSON.stringify({ mirror: true, zoom: 2 }));
    expect((await load()).getSnapshot().config).toEqual({ mirror: true, fill: false, zoom: 2, front: false });

    localStorage.setItem('link.vcam.config', '{oops');
    expect((await load()).getSnapshot().config.mirror).toBe(false);
  });

  it('clamps zoom to what the lenses allow, saves it and notifies subscribers', async () => {
    const cm = await load();
    const listener = vi.fn();
    const off = cm.subscribe(listener);

    cm.setConfig({ zoom: 50 });
    expect(cm.getSnapshot().config.zoom).toBe(10);
    cm.setConfig({ zoom: 0.1 });
    expect(cm.getSnapshot().config.zoom).toBe(1);
    // The front camera has a smaller range.
    cm.setConfig({ front: true, zoom: 9 });
    expect(cm.getSnapshot().config.zoom).toBe(4);
    expect(JSON.parse(localStorage.getItem('link.vcam.config') ?? '{}')).toMatchObject({ front: true, zoom: 4 });
    expect(listener).toHaveBeenCalled();

    off();
    listener.mockClear();
    cm.resetConfig();
    expect(cm.getSnapshot().config).toEqual({ mirror: false, fill: false, zoom: 1, front: false });
    expect(listener).not.toHaveBeenCalled();
  });

  it('flips between the back and front cameras', async () => {
    const cm = await load();
    cm.flipCamera();
    expect(cm.getSnapshot().facing).toBe('front');
    cm.flipCamera();
    expect(cm.getSnapshot().facing).toBe('back');
  });
});

describe('which phone feeds the virtual camera', () => {
  const phones = [
    { id: 'b-phone', name: 'Bee' },
    { id: 'a-phone', name: 'Ay' },
  ];

  it('lists eligible phones in a stable order and uses the first by default', async () => {
    const cm = await load();
    cm.setPhones(phones);
    expect(cm.getSnapshot().phones.map((p) => p.id)).toEqual(['a-phone', 'b-phone']);
    expect(cm.getSnapshot().activePhone).toBe('a-phone');
  });

  it('does not re-render for the same list', async () => {
    const cm = await load();
    cm.setPhones(phones);
    const listener = vi.fn();
    cm.subscribe(listener);
    cm.setPhones([...phones].reverse());
    expect(listener).not.toHaveBeenCalled();
  });

  it('prefers a pinned phone, then the one last previewed, while they are available', async () => {
    localStorage.setItem('link.vcam.phone', 'b-phone');
    const cm = await load();
    cm.setPhones(phones);
    expect(cm.getSnapshot().activePhone).toBe('b-phone');

    cm.setPreferredPhone('a-phone');
    expect(cm.getSnapshot().preferredPhone).toBe('a-phone');
    expect(cm.getSnapshot().activePhone).toBe('a-phone');

    // A pinned phone that is not connected is passed over.
    cm.setPreferredPhone('gone-phone');
    expect(cm.getSnapshot().activePhone).toBe('b-phone');

    cm.setPreferredPhone('');
    expect(localStorage.getItem('link.vcam.phone.pinned')).toBeNull();
    expect(cm.getSnapshot().preferredPhone).toBe('');
  });
});

describe('virtual webcam switch', () => {
  it('reads support from the native side and restores the saved switch', async () => {
    localStorage.setItem('link.vcam.auto', '1');
    const cm = await load({
      vcamStatus: vi.fn(() => Promise.resolve({ supported: true, available: true, registered: true, active: false, connected: false, cameraName: 'Cam X' })),
    });
    await cm.init();
    const snap = cm.getSnapshot();
    expect(snap.supported).toBe(true);
    expect(snap.virtualEnabled).toBe(true);
    expect(snap.cameraName).toBe('Cam X');
  });

  it('treats a failing status call as unsupported', async () => {
    const cm = await load({ vcamStatus: vi.fn(() => Promise.reject('no driver')) });
    await cm.init();
    expect(cm.getSnapshot().supported).toBe(false);
    expect(cm.getSnapshot().virtualEnabled).toBe(false);
  });

  it('asks for the H.264 component instead of starting without it', async () => {
    const requestH264Component = vi.fn(() => Promise.resolve());
    const vcamStart = vi.fn(() => Promise.resolve());
    const cm = await load({ h264Status: vi.fn(() => Promise.resolve({ supported: true, installed: false })), requestH264Component, vcamStart });
    await cm.setVirtualEnabled(true);
    expect(vcamStart).not.toHaveBeenCalled();
    expect(requestH264Component).toHaveBeenCalledWith('camera');
    expect(cm.getSnapshot().virtualEnabled).toBe(false);
    expect(cm.getSnapshot().virtualError).toMatch(/H\.264/);
    expect(cm.getSnapshot().virtualBusy).toBe(false);
  });

  it('reports a failed start (a plain string rejection) and stays off', async () => {
    const cm = await load({
      h264Status: vi.fn(() => Promise.resolve({ supported: true, installed: true })),
      vcamStart: vi.fn(() => Promise.reject('Administrator permission was refused')),
    });
    await cm.setVirtualEnabled(true);
    expect(cm.getSnapshot().virtualEnabled).toBe(false);
    expect(cm.getSnapshot().virtualError).toBe('Administrator permission was refused');
  });

  it('turning it off stops the camera and remembers the choice', async () => {
    const vcamStop = vi.fn(() => Promise.resolve());
    const cm = await load({
      h264Status: vi.fn(() => Promise.resolve({ supported: true, installed: true })),
      vcamStart: vi.fn(() => Promise.resolve()),
      vcamStop,
    });
    await cm.setVirtualEnabled(true);
    expect(cm.getSnapshot().virtualEnabled).toBe(true);
    expect(localStorage.getItem('link.vcam.auto')).toBe('1');

    await cm.setVirtualEnabled(false);
    expect(cm.getSnapshot().virtualEnabled).toBe(false);
    expect(localStorage.getItem('link.vcam.auto')).toBe('0');
    expect(vcamStop).toHaveBeenCalled();
  });
});
