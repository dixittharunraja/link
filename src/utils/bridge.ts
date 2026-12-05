import type { LinkApi } from '../types/link';
import { IS_ANDROID } from './platform';

// The only place the UI talks to native code. Each platform's LinkApi lives in its own module (src/bridge/desktop.ts
// over Tauri commands, src/bridge/android.ts over the Android plugin), loaded with a dynamic import so a device
// downloads only its own. Both check every payload from native code and from peers before the UI sees it
// (src/bridge/payloads.ts). App code reaches it through `link` (src/bridge/link.ts), never window.link.

let installing: Promise<LinkApi> | undefined;

/**
 * Builds window.link for this platform. main.tsx awaits it before rendering the app. A desktop page that already
 * has a window.link (a test or a dev harness) keeps it.
 */
export function installBridge(): Promise<LinkApi> {
  installing ??= (IS_ANDROID
    ? import('../bridge/android').then((m) => m.createAndroidLink())
    : 'link' in window
      ? Promise.resolve(window.link)
      : import('../bridge/desktop').then((m) => m.createDesktopLink())
  ).then((api) => {
    window.link = api;
    return api;
  });
  return installing;
}
