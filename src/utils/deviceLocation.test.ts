// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocationReport } from '../types/link';
import { installLink } from '../test/mockLink';
import { ago, embedMapUrl, formatAccuracy, mapsUrl, validCoordinates, type DeviceFix } from './deviceLocation';
import { formatDate } from '../i18n';

const fix = (over: Partial<DeviceFix> = {}): DeviceFix => ({
  latitude: 12.9715987,
  longitude: 77.5945627,
  accuracy: 20,
  time: 1_000_000,
  fresh: true,
  receivedAt: 1_000_000,
  ...over,
});

describe('mapsUrl', () => {
  it('builds the one OpenStreetMap shape the native allow-list accepts', () => {
    expect(mapsUrl(fix())).toBe(
      'https://www.openstreetmap.org/?mlat=12.971599&mlon=77.594563#map=17/12.971599/77.594563',
    );
  });

  it('contains nothing but numbers in the query and fragment', () => {
    const url = mapsUrl(fix({ latitude: -33.8688, longitude: -151.2093, accuracy: 3000 }));
    const parsed = new URL(url ?? '');
    expect(parsed.origin + parsed.pathname).toBe('https://www.openstreetmap.org/');
    expect([...parsed.searchParams.keys()]).toEqual(['mlat', 'mlon']);
    for (const v of parsed.searchParams.values()) expect(v).toMatch(/^-?\d+\.\d+$/);
    expect(parsed.hash).toMatch(/^#map=\d+\/-?\d+\.\d+\/-?\d+\.\d+$/);
  });

  it('picks a wider zoom for a rougher fix', () => {
    const zoom = (accuracy?: number) => Number(/#map=(\d+)\//.exec(mapsUrl(fix({ accuracy })) ?? '')?.[1]);
    expect(zoom(10)).toBeGreaterThan(zoom(300));
    expect(zoom(300)).toBeGreaterThan(zoom(3000));
    expect(zoom(3000)).toBeGreaterThan(zoom(50_000));
    expect(zoom(undefined)).toBe(15);
  });

  it('refuses coordinates that are not a place', () => {
    expect(mapsUrl(fix({ latitude: 91 }))).toBeNull();
    expect(mapsUrl(fix({ longitude: -180.5 }))).toBeNull();
    expect(mapsUrl(fix({ latitude: Number.NaN }))).toBeNull();
    expect(mapsUrl(fix({ longitude: Number.POSITIVE_INFINITY }))).toBeNull();
  });
});

describe('validCoordinates', () => {
  it('accepts the edges and rejects non-numbers', () => {
    expect(validCoordinates(90, 180)).toBe(true);
    expect(validCoordinates(-90, -180)).toBe(true);
    expect(validCoordinates('12', 77)).toBe(false);
    expect(validCoordinates(12, null)).toBe(false);
  });
});

describe('embedMapUrl', () => {
  const bbox = (accuracy: number) =>
    (new URL(embedMapUrl(fix({ latitude: 0, longitude: 0, accuracy }))).searchParams.get('bbox') ?? '').split(',').map(Number);

  it('frames the fix with a bounding box around it and a marker on it', () => {
    const url = new URL(embedMapUrl(fix({ latitude: 0, longitude: 0, accuracy: 100 })));
    const [west, south, east, north] = bbox(100);
    expect(west).toBeLessThan(0);
    expect(east).toBeGreaterThan(0);
    expect(south).toBeCloseTo(-north, 6);
    expect(url.searchParams.get('marker')).toBe('0,0');
  });

  it('keeps the box within limits for a tiny or huge accuracy', () => {
    const span = (accuracy: number) => {
      const [w, , e] = bbox(accuracy);
      return e - w;
    };
    expect(span(1)).toBeCloseTo(span(60), 6);
    expect(span(1_000_000)).toBeCloseTo(span(20_000), 6);
  });
});

describe('formatting', () => {
  it('formats accuracy in metres, then kilometres', () => {
    expect(formatAccuracy(undefined)).toBe('accuracy unknown');
    expect(formatAccuracy(12.4)).toBe('±12 m');
    expect(formatAccuracy(2500)).toBe('±2.5 km');
  });

  it('says how long ago a fix was taken', () => {
    const now = 10_000_000_000;
    expect(ago(now - 10_000, now)).toBe('just now');
    expect(ago(now + 5_000, now)).toBe('just now');
    expect(ago(now - 3 * 60_000, now)).toBe('3 minutes ago');
    expect(ago(now - 2 * 3_600_000, now)).toBe('2 hours ago');
    expect(ago(now - 24 * 3_600_000, now)).toBe('yesterday');
    expect(ago(now - 3 * 24 * 3_600_000, now)).toBe('3 days ago');
    expect(ago(now - 30 * 24 * 3_600_000, now)).toBe(formatDate(now - 30 * 24 * 3_600_000));
  });
});

describe('location tracking', () => {
  let deliver: (deviceId: string, body: LocationReport) => void = () => {};
  const onLocationReceived = vi.fn((cb: (deviceId: string, body: LocationReport) => void) => {
    deliver = cb;
    return () => {};
  });
  const requestDeviceLocation = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    onLocationReceived.mockClear();
    requestDeviceLocation.mockClear();
    installLink({ onLocationReceived, requestDeviceLocation });
  });

  afterEach(() => {
    Reflect.deleteProperty(window, 'link');
  });

  it('keeps the newest valid fix per device and tells listeners', async () => {
    const mod = await import('./deviceLocation');
    const seen: [string, DeviceFix | null, string | null][] = [];
    const off = mod.onLocation((id, f, status) => seen.push([id, f, status]));
    await mod.requestLocation('phone');
    expect(requestDeviceLocation).toHaveBeenCalledWith('phone');

    deliver('phone', { status: 'fix', latitude: 1, longitude: 2, accuracy: 30, time: 5000, fresh: true, provider: 'gps' });
    expect(mod.lastLocation('phone')).toMatchObject({ latitude: 1, longitude: 2, accuracy: 30, provider: 'gps', fresh: true });
    expect(seen).toHaveLength(1);

    // A status without a fix reaches listeners but leaves the stored position alone.
    deliver('phone', { status: 'off' });
    expect(seen[1]).toEqual(['phone', null, 'off']);
    expect(mod.lastLocation('phone')?.latitude).toBe(1);

    off();
    deliver('phone', { status: 'done' });
    expect(seen).toHaveLength(2);
  });

  it('ignores malformed coordinates from another device', async () => {
    const mod = await import('./deviceLocation');
    mod.startLocationTracking();
    deliver('phone', { status: 'fix', latitude: 'north', longitude: 2 });
    deliver('phone', { status: 'fix', latitude: Number.NaN, longitude: 2 });
    expect(mod.lastLocation('phone')).toBeNull();
  });

  it('does not let a much less accurate fix from the same minute replace a good one', async () => {
    const mod = await import('./deviceLocation');
    mod.startLocationTracking();
    deliver('phone', { status: 'fix', latitude: 1, longitude: 1, accuracy: 10, time: 100_000 });
    deliver('phone', { status: 'fix', latitude: 9, longitude: 9, accuracy: 900, time: 90_000 });
    expect(mod.lastLocation('phone')?.latitude).toBe(1);
    // A fix taken well after the stored one wins even if it is rougher.
    deliver('phone', { status: 'fix', latitude: 5, longitude: 5, accuracy: 900, time: 300_000 });
    expect(mod.lastLocation('phone')?.latitude).toBe(5);
  });

  it('subscribes to the bridge only once', async () => {
    const mod = await import('./deviceLocation');
    mod.startLocationTracking();
    mod.startLocationTracking();
    expect(onLocationReceived).toHaveBeenCalledTimes(1);
  });

  it('survives a corrupt stored fix', async () => {
    localStorage.setItem('link.lastLocation.phone', '{not json');
    const mod = await import('./deviceLocation');
    expect(mod.lastLocation('phone')).toBeNull();
  });
});
