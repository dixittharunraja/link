import { useEffect, useState } from 'react';
import { pushBackHandler } from '../../utils/backNav';
import { useLatestRef } from './useLatestRef';
import { link } from '../../bridge/link';

/** A second Back within this long of the first ends the session. */
export const EXIT_WINDOW_MS = 1500;

/**
 * The phone side of the viewer (only when `enabled`):
 * - Immersive full screen, and edge swipes claimed so they reach the mirrored device instead of triggering
 *   this phone's back/home gestures. Both are cleared on unmount.
 * - Back is swallowed. Android's back gesture can't be excluded along the whole edge (the system caps the
 *   excluded height), so a stray edge swipe would otherwise fall through to App's root back handler and
 *   switch tab or minimise the app mid-session. The first press shows a hint (the returned flag); a second
 *   within EXIT_WINDOW_MS calls `onExit`.
 */
export function usePhoneViewerChrome(enabled: boolean, onExit: () => void): boolean {
  const onExitRef = useLatestRef(onExit);
  const [exitHint, setExitHint] = useState(false);

  useEffect(() => {
    if (!enabled) return undefined;
    // Cosmetic: without them the bars stay visible and an edge swipe may reach this phone, which Back handles.
    const ignore = () => {};
    link.setImmersiveMode(true).catch(ignore);
    link.setSystemGestureExclusion(true).catch(ignore);
    return () => {
      link.setImmersiveMode(false).catch(ignore);
      link.setSystemGestureExclusion(false).catch(ignore);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    let lastBack = 0;
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    const popBack = pushBackHandler(() => {
      const now = Date.now();
      clearTimeout(hintTimer);
      if (now - lastBack < EXIT_WINDOW_MS) {
        onExitRef.current();
        return true;
      }
      lastBack = now;
      setExitHint(true);
      hintTimer = setTimeout(() => setExitHint(false), EXIT_WINDOW_MS);
      return true;
    });
    return () => {
      popBack();
      clearTimeout(hintTimer);
    };
  }, [enabled, onExitRef]);

  return exitHint;
}
