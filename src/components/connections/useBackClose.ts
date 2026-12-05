import { useEffect, useRef } from 'react';
import { pushBackHandler } from '../../utils/backNav';

/** While `open`, the Back key (Android) calls `close` instead of leaving the screen. */
export function useBackClose(open: boolean, close: () => void): void {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (!open) return;
    return pushBackHandler(() => {
      closeRef.current();
      return true;
    });
  }, [open]);
}
