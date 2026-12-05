import { formatDistance, formatRelativeTime, t } from '../i18n';
import type { LocationReport } from '../types/link';
import { link } from '../bridge/link';

// Locate: positions reported by paired devices (link.location, see LinkLocation.java). The newest
// fix per device is kept on this device, so a phone that is later lost and offline still shows
// where it was last seen. Kept in localStorage: it is this device's own record, never shared.

export interface DeviceFix {
  latitude: number;
  longitude: number;
  /** Radius in metres within which the device is likely to be (about 68% confidence). */
  accuracy?: number;
  altitude?: number;
  speed?: number;
  provider?: string;
  /** When the device took the fix (ms since epoch); an old remembered fix can arrive now. */
  time: number;
  /** Taken for this request, not a remembered one. */
  fresh: boolean;
  /** When this device received it. */
  receivedAt: number;
}

/** What the located device said besides a fix. */
export type LocateStatus = 'noPermission' | 'notAllowed' | 'off' | 'unavailable' | 'done';

type Listener = (deviceId: string, fix: DeviceFix | null, status: LocateStatus | null) => void;

const STORAGE_PREFIX = 'link.lastLocation.';
const listeners = new Set<Listener>();
let started = false;

const linkApi = () => link;

function read(deviceId: string): DeviceFix | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + deviceId);
    return raw ? (JSON.parse(raw) as DeviceFix) : null;
  } catch {
    return null;
  }
}

function write(deviceId: string, fix: DeviceFix) {
  try {
    localStorage.setItem(STORAGE_PREFIX + deviceId, JSON.stringify(fix));
  } catch {
    // Storage full or blocked: the fix still reaches an open Locate screen.
  }
}

/** The newest position known for a device, or null. */
export function lastLocation(deviceId: string): DeviceFix | null {
  return read(deviceId);
}

/** Whether `next` should replace `current` as the device's position. */
function better(next: DeviceFix, current: DeviceFix | null): boolean {
  if (!current) return true;
  // A newer fix wins unless it is far less accurate and taken within a minute of the current one.
  if (next.time > current.time + 60_000) return true;
  if (next.time < current.time - 60_000) return false;
  return (next.accuracy ?? Infinity) <= (current.accuracy ?? Infinity) || next.time > current.time;
}

/** A finite number from another device's JSON, or undefined. */
function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function handle(deviceId: string, body: LocationReport) {
  if (!body || typeof body !== 'object') return;
  const latitude = finite(body.latitude);
  const longitude = finite(body.longitude);
  if (body.status === 'fix' && latitude !== undefined && longitude !== undefined) {
    const fix: DeviceFix = {
      latitude,
      longitude,
      accuracy: finite(body.accuracy),
      altitude: finite(body.altitude),
      speed: finite(body.speed),
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      time: finite(body.time) ?? Date.now(),
      fresh: !!body.fresh,
      receivedAt: Date.now(),
    };
    if (better(fix, read(deviceId))) write(deviceId, fix);
    listeners.forEach((l) => l(deviceId, fix, null));
  } else if (typeof body.status === 'string') {
    listeners.forEach((l) => l(deviceId, null, body.status as LocateStatus));
  }
}

/** Listens for positions from every paired device; called once at startup so "last seen" is kept
 *  even while no Locate screen is open. */
export function startLocationTracking() {
  const api = linkApi();
  if (started || !api.onLocationReceived) return;
  started = true;
  api.onLocationReceived((deviceId, body) => handle(deviceId, body));
}

export function onLocation(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function requestLocation(deviceId: string) {
  startLocationTracking();
  return linkApi().requestDeviceLocation(deviceId);
}

/** "3 minutes ago", "yesterday", or a date (Intl.RelativeTimeFormat, in the user's locale). */
export function ago(time: number, now = Date.now()): string {
  return formatRelativeTime(time, now);
}

export function formatAccuracy(accuracy?: number): string {
  if (accuracy === undefined) return t('devices.accuracyUnknown');
  return '±' + formatDistance(accuracy);
}

/** Whether a latitude/longitude pair is a real place (a remembered fix comes back from localStorage untyped). */
export function validCoordinates(latitude: unknown, longitude: unknown): boolean {
  return (
    typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180
  );
}

/** A zoom level that frames the accuracy radius: street level for a precise fix, a town for a rough one. */
function mapZoom(accuracy?: number): number {
  if (accuracy === undefined || !Number.isFinite(accuracy)) return 15;
  if (accuracy <= 50) return 17;
  if (accuracy <= 500) return 15;
  if (accuracy <= 5000) return 13;
  return 11;
}

/**
 * The fix on OpenStreetMap, opened in the browser. open_external (Rust) allows only this exact shape:
 * https://www.openstreetmap.org/?mlat=LAT&mlon=LON#map=ZOOM/LAT/LON with plain numbers, so nothing but
 * digits, a sign and a decimal point may go in. Null when the coordinates are not a real place.
 */
export function mapsUrl(fix: DeviceFix): string | null {
  if (!validCoordinates(fix.latitude, fix.longitude)) return null;
  const lat = fix.latitude.toFixed(6);
  const lon = fix.longitude.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${mapZoom(fix.accuracy)}/${lat}/${lon}`;
}

/** An OpenStreetMap view framed on the fix, wide enough to show its accuracy radius. */
export function embedMapUrl(fix: DeviceFix): string {
  const radius = Math.min(Math.max(fix.accuracy ?? 100, 60), 20_000) * 2.5;
  const dLat = radius / 111_320;
  const dLon = radius / (111_320 * Math.max(Math.cos((fix.latitude * Math.PI) / 180), 0.01));
  const bbox = [fix.longitude - dLon, fix.latitude - dLat, fix.longitude + dLon, fix.latitude + dLat].map((v) => v.toFixed(6)).join(',');
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${fix.latitude},${fix.longitude}`;
}
