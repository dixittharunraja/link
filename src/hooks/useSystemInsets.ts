import { useEffect } from 'react';
import type { SystemInsets } from '../types/link';
import { link } from '../bridge/link';
import { IS_ANDROID } from '../utils/platform';

/** Sets --inset-top/right/bottom/left (index.css) to the system bars' real size. */
export function applySystemInsets(insets: SystemInsets, root: HTMLElement = document.documentElement): void {
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    // Never less than what the browser itself reports (a display cutout it already knows of).
    root.style.setProperty(`--inset-${side}`, `max(env(safe-area-inset-${side}, 0px), ${insets[side]}px)`);
  }
}

/**
 * On a phone, keeps the layout clear of the status bar and the navigation bar. The app draws edge to edge, and
 * the WebView reports env(safe-area-inset-*) as 0 for the system bars on many Android versions, so with the
 * three-button navigation bar the bottom of the app ran under it. The phone measures them instead
 * (MainActivity.watchSystemInsets) and tells the page again when they change.
 */
export function useSystemInsets(): void {
  useEffect(() => {
    if (!IS_ANDROID) return;
    let alive = true;
    link.getSystemInsets().then((insets) => { if (alive) applySystemInsets(insets); }, () => {});
    const off = link.onSystemInsets(applySystemInsets);
    return () => {
      alive = false;
      off();
    };
  }, []);
}
