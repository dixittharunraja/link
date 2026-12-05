import type React from 'react';
import { useEffect, useRef } from 'react';
import { IS_ANDROID } from '../../utils/platform';
import type { FsEntry } from './fileTypes';

const LONG_PRESS_MS = 500;

/**
 * Click and long-press handling shared by list rows and grid cells. A long press (touch) or a
 * Ctrl/Cmd-click selects the item and enters selection mode; in selection mode a plain click
 * toggles it; otherwise a click opens it. Clicks on the item's own buttons are left to them, except its main
 * button (data-item-main), which is how the keyboard, the D-pad and screen readers press the item: Enter, Space
 * or OK on it fires a click that lands here.
 */
const onOwnButton = (target: EventTarget) => !!(target as HTMLElement).closest('button:not([data-item-main])');

export function useItemPress(item: FsEntry, selectMode: boolean, onOpen: (item: FsEntry) => void, onSelect?: (item: FsEntry) => void) {
  const timer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  return {
    onClick: (e: React.MouseEvent) => {
      if (onOwnButton(e.target)) return;
      if (longPressed.current) {
        longPressed.current = false;
        return;
      }
      if (onSelect && (selectMode || e.ctrlKey || e.metaKey)) onSelect(item);
      else onOpen(item);
    },
    onTouchStart: (e: React.TouchEvent) => {
      if (!onSelect || onOwnButton(e.target)) return;
      longPressed.current = false;
      start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      cancel();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        longPressed.current = true;
        onSelect(item);
        navigator.vibrate?.(15);
      }, LONG_PRESS_MS);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (start.current && Math.hypot(t.clientX - start.current.x, t.clientY - start.current.y) > 10) cancel();
    },
    onTouchEnd: cancel,
    onTouchCancel: cancel,
    // Android shows a context menu on long press; the press selects instead.
    onContextMenu: (e: React.MouseEvent) => {
      if (IS_ANDROID) e.preventDefault();
    },
  };
}
