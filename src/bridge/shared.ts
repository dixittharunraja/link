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

/** A subscription to an event this platform never fires. */
export const noopUnsub = (_cb?: unknown): Unsubscribe => () => {};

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

export function supportsOf(features: readonly LinkFeature[]): (feature: LinkFeature) => boolean {
  const set = new Set(features);
  return (feature) => set.has(feature);
}
