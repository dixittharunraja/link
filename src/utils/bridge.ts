import { invoke } from '@tauri-apps/api/core';
import type { LinkApi } from '../types/link';
import { loadFeatures } from '../bridge/shared';
import { IS_ANDROID } from './platform';

// The only place the UI talks to native code: src/bridge/native.ts, Tauri commands and events on every platform,
// loaded with a dynamic import. It checks every payload from native code and from peers before the UI sees it
// (src/bridge/payloads.ts). App code reaches it through `link` (src/bridge/link.ts), never window.link.

// What the core says this platform has (the capability report); the page starts without it if it cannot answer.
const features = () => loadFeatures(() => invoke('app_features'));

let installing: Promise<LinkApi> | undefined;

/**
 * Builds window.link for this platform. main.tsx awaits it before rendering the app. A desktop page that already
 * has a window.link (a test or a dev harness) keeps it.
 */
export function installBridge(): Promise<LinkApi> {
  installing ??= ('link' in window && !IS_ANDROID
    ? Promise.resolve(window.link)
    : Promise.all([features(), import('../bridge/native')]).then(([list, m]) => m.createLink(list))
  ).then((api) => {
    window.link = api;
    return api;
  });
  return installing;
}
