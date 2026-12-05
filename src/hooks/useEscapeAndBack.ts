import { useEffect, useRef } from 'react';
import { pushBackHandler } from '../utils/backNav';

// Open closables, innermost last. Escape closes only the top one, so Escape in a dialog opened from a
// dialog (or a panel) does not close both.
const escapeStack: object[] = [];

export function useEscapeAndBack(onClose?: () => void, open: boolean = true) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const enabled = open && !!onClose;

  useEffect(() => {
    if (!enabled) return undefined;
    const token = {};
    escapeStack.push(token);

    const unregisterBack = pushBackHandler(() => {
      onCloseRef.current?.();
      return true;
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escapeStack[escapeStack.length - 1] !== token) return;
      onCloseRef.current?.();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      unregisterBack();
      window.removeEventListener('keydown', handleKeyDown);
      const at = escapeStack.lastIndexOf(token);
      if (at >= 0) escapeStack.splice(at, 1);
    };
  }, [enabled]);
}
