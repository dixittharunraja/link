import type { LinkApi } from '../types/link';

/**
 * The native bridge, for every module of the app. main.tsx installs the platform's implementation as
 * `window.link` before the app loads; each member is looked up when it is used, so importing this never
 * depends on load order, and tests can swap `window.link` freely.
 */
export const link: LinkApi = new Proxy({} as LinkApi, {
  get: (_target, key) => Reflect.get(window.link, key),
  has: (_target, key) => key in window.link,
});
