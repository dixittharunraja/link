// What both platform bridges share: the event hub that checks every payload before a subscriber sees it, and the
// stubs a platform uses for a member whose feature lives only on the other one.
import type { LinkFeature } from '../types/link';
import { createEventHub } from '../utils/subscriptions';
import { guard } from './validate';

type Unsubscribe = () => void;

/**
 * One native listener per event name, fanned out to every subscriber (utils/subscriptions.ts). `on` parses each
 * payload once per subscriber with `parse`; a payload that does not parse is reported and dropped, so a
 * subscriber only ever sees the typed value.
 */
export function createTypedHub(attach: (eventName: string, dispatch: (data: unknown) => void) => () => void) {
  const subscribe = createEventHub<unknown>(attach);
  return function on<T>(eventName: string, parse: (data: unknown) => T, deliver: (value: T) => void): Unsubscribe {
    return subscribe(eventName, (data) => {
      const value = guard(eventName, parse, data);
      if (value !== null) deliver(value);
    });
  };
}

/** A request this platform accepts and has nothing to do for. */
export const done = (): Promise<void> => Promise.resolve();

/** Raised by a stub whose caller needs a real answer (a transfer id, a camera) that this platform cannot give. */
export class UnsupportedError extends Error {
  constructor(readonly feature: LinkFeature, message: string) {
    super(message);
    this.name = 'UnsupportedError';
  }
}

export const unsupported = <T = never>(feature: LinkFeature, message: string): Promise<T> =>
  Promise.reject(new UnsupportedError(feature, message));

const ALL_FEATURES: readonly LinkFeature[] = [
  'locationAccess', 'deviceApps', 'sharedFiles', 'immersiveMode', 'mouseRelay', 'joystickController', 'remoteMicHost',
  'remoteControlHost', 'vibrate', 'recentPhotos', 'shareOffers', 'commands', 'virtualCamera', 'h264', 'driveMount',
  'remoteMicListen', 'audioDevices', 'localOutputs', 'portalSaveDir', 'openAtLogin', 'joystickHost',
] satisfies readonly LinkFeature[];

/** How long the page waits for the capability report before starting without the optional screens. */
const FEATURES_WAIT_MS = 3000;

/** The optional screens this platform has, as the core reports them (app_features); none when it cannot say in time. */
export async function loadFeatures(ask: () => Promise<unknown>): Promise<LinkFeature[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FEATURES_WAIT_MS); });
  try {
    const reported = await Promise.race([ask(), late]);
    return Array.isArray(reported) ? ALL_FEATURES.filter((f) => reported.includes(f)) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function supportsOf(features: readonly LinkFeature[]): (feature: LinkFeature) => boolean {
  const set = new Set(features);
  return (feature) => set.has(feature);
}
