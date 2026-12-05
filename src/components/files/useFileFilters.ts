import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { FsEntry, SortKey, SortOrder } from './fileTypes';

/**
 * What of the open folder is listed and in what order: search, hidden files, and sorting. Folders
 * always come first. `filteredItemsRef` mirrors the result for callbacks that must stay stable.
 */
export function useFileFilters(items: FsEntry[]) {
  const [searchQuery, setSearchQuery] = useState('');
  // Deferred so typing stays responsive while the re-filter of a large list catches up.
  const deferredQuery = useDeferredValue(searchQuery);
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc');
  const [showHidden, setShowHidden] = useState<boolean>(() => {
    try { return localStorage.getItem('link-fs-show-hidden') === 'true'; } catch { return false; }
  });

  const toggleShowHidden = () => {
    setShowHidden((prev) => {
      const next = !prev;
      try { localStorage.setItem('link-fs-show-hidden', String(next)); } catch {}
      return next;
    });
  };

  const toggleSort = useCallback((type: SortKey) => {
    if (sortBy === type) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(type);
      setSortOrder('asc');
    }
  }, [sortBy, sortOrder]);

  // Memoized so unrelated renders do not re-sort the whole directory.
  const filteredItems = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    let base = showHidden ? items : items.filter((item) => !item.name.startsWith('.'));
    if (needle) {
      base = base.filter((item) => item.name.toLowerCase().includes(needle));
    }

    // localeCompare is markedly slower than a plain collator over thousands of names.
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

    return base.sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;

      let comparison = 0;
      if (sortBy === 'name') {
        comparison = collator.compare(a.name, b.name);
      } else if (sortBy === 'size') {
        comparison = a.size - b.size;
      } else if (sortBy === 'date') {
        comparison = (a.mtime || 0) - (b.mtime || 0);
      }

      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [items, deferredQuery, sortBy, sortOrder, showHidden]);

  const filteredItemsRef = useRef<FsEntry[]>([]);
  useEffect(() => {
    filteredItemsRef.current = filteredItems;
  }, [filteredItems]);

  return { searchQuery, setSearchQuery, sortBy, sortOrder, toggleSort, showHidden, toggleShowHidden, filteredItems, filteredItemsRef };
}
