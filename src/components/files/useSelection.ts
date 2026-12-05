import { useCallback, useEffect, useState, type RefObject } from 'react';
import { pushBackHandler } from '../../utils/backNav';
import type { FsEntry } from './fileTypes';

/**
 * Multi-select: paths of the ticked items in the current folder. Selection mode is on while anything is
 * ticked; in it a click on an item ticks it instead of opening it. A selection belongs to one folder, so
 * it is cleared whenever the device or folder changes. `shownRef` holds the items currently listed (Select all).
 */
export function useSelection(deviceId: string, currentPath: string | null, shownRef: RefObject<FsEntry[]>) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectMode = selected.size > 0;
  const exitSelect = useCallback(() => setSelected(new Set()), []);
  const handleSelect = useCallback((item: FsEntry) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(item.path)) next.delete(item.path);
      else next.add(item.path);
      return next;
    });
  }, []);

  useEffect(() => { exitSelect(); }, [currentPath, deviceId, exitSelect]);

  useEffect(() => {
    if (!selectMode) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') exitSelect(); };
    window.addEventListener('keydown', onKey);
    const popBack = pushBackHandler(() => { exitSelect(); return true; });
    return () => {
      window.removeEventListener('keydown', onKey);
      popBack();
    };
  }, [selectMode, exitSelect]);

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      const shown = shownRef.current ?? [];
      const all = shown.length > 0 && shown.every((i) => prev.has(i.path));
      return all ? new Set() : new Set(shown.map((i) => i.path));
    });
  }, [shownRef]);

  return { selected, selectMode, exitSelect, handleSelect, toggleSelectAll };
}
