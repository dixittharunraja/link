import type { LinkApi } from '../types/link';
import { fakeLink } from './fakeLink';

/**
 * Installs a stand-in for window.link: the complete fake bridge (every member, with harmless defaults) with the
 * members a test cares about replaced. The app reaches the bridge through `link` (src/bridge/link.ts), which reads
 * window.link on every use, so this is the seam every UI test uses instead of the native side.
 */
export function installLink(partial: Partial<LinkApi>): LinkApi {
  const base = fakeLink.api;
  const api = new Proxy({} as LinkApi, {
    get: (_target, key) => (key in partial ? (partial as Record<PropertyKey, unknown>)[key] : Reflect.get(base, key)),
    has: (_target, key) => key in partial || key in base,
  });
  window.link = api;
  return api;
}
