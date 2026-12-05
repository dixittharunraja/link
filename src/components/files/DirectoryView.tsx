import React, { useEffect, useMemo, useState } from 'react';
import {
  COMPACT_ACTIONS, GRID_CELL_H, GRID_GAP, GRID_MIN_W, GRID_PAD, LIST_HEADER_H, LIST_ROW_H, OVERSCAN_ROWS,
  VIRTUALIZE_THRESHOLD, type FsEntry, type SortKey, type SortOrder, type ViewMode,
} from './fileTypes';
import { ACTIONS_COL_CLASS, CheckButton, FileCell, FileRow } from './FileItems';
import ItemActionSheet from './ItemActionSheet';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './files.css';

/** A column header that sorts the list. Its name says what it sorts by and the current direction. */
const SortHeader: React.FC<{ label: string; active: boolean; order: SortOrder; onClick: () => void; className: string }> = ({ label, active, order, onClick, className }) => (
  <button
    type="button"
    className={`btn-reset fxf-sort ${className}`}
    onClick={onClick}
    aria-label={active ? t(order === 'asc' ? 'files.sortedAsc' : 'files.sortedDesc', { column: label }) : t('files.sortBy', { column: label })}
  >
    {label} <span aria-hidden="true">{active ? (order === 'asc' ? '▲' : '▼') : ''}</span>
  </button>
);

interface DirectoryViewProps {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  viewMode: ViewMode;
  items: FsEntry[];
  deviceId: string;
  downloadingPath: string | null;
  sortBy: SortKey;
  sortOrder: SortOrder;
  onToggleSort: (type: SortKey) => void;
  onOpen: (item: FsEntry) => void;
  onDownload: (item: FsEntry) => void;
  onRename: (item: FsEntry) => void;
  onDelete: (item: FsEntry) => void;
  selectMode: boolean;
  selected: Set<string>;
  onSelect: (item: FsEntry) => void;
  onToggleAll: () => void;
  /** Whether a search or the hidden-files filter is narrowing the list. */
  filtered?: boolean;
}

/** Stands in for the rows windowed out above or below, so the scrollbar keeps the whole list's length. */
const Spacer: React.FC<{ height: number; className: string }> = ({ height, className }) => (
  height > 0 ? <div className={className} style={{ height: `${height}px` }} /> : null
);

/**
 * Owns the scroll-derived window, so a scroll frame re-renders only the rows and not the whole
 * explorer. The scroll listener is attached only when windowing is in effect; smaller folders
 * scroll with no JavaScript involved.
 */
const DirectoryView: React.FC<DirectoryViewProps> = React.memo(({
  scrollRef,
  viewMode,
  items,
  deviceId,
  downloadingPath,
  sortBy,
  sortOrder,
  onToggleSort,
  onOpen,
  onDownload,
  onRename,
  onDelete,
  selectMode,
  selected,
  onSelect,
  onToggleAll,
  filtered = false,
}) => {
  const virtualize = items.length > VIRTUALIZE_THRESHOLD;
  const [scrollTop, setScrollTop] = useState(0);
  const [sheetItem, setSheetItem] = useState<FsEntry | null>(null);
  const onMore = COMPACT_ACTIONS ? setSheetItem : undefined;
  const [viewport, setViewport] = useState({ height: 0, width: 0 });

  useEffect(() => {
    if (!virtualize) return;
    const el = scrollRef.current;
    if (!el) return;

    let frame = 0;
    const onScroll = () => {
      // At most one state write per frame; scroll events fire far more often.
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setScrollTop(el.scrollTop);
      });
    };

    const measure = () => setViewport({ height: el.clientHeight, width: el.clientWidth });
    measure();

    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);

    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [virtualize, scrollRef]);

  // Re-read the offset when the listing changes: a new directory scrolls to the top, but sorting
  // or filtering keeps the current position.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) setScrollTop(el.scrollTop);
  }, [items, scrollRef]);

  const listWindow = useMemo(() => {
    const total = items.length;
    if (!virtualize || viewport.height === 0) return { items, padTop: 0, padBottom: 0 };

    // The header scrolls with the rows, so its height is subtracted first.
    const offset = Math.max(0, scrollTop - LIST_HEADER_H);
    const first = Math.max(0, Math.floor(offset / LIST_ROW_H) - OVERSCAN_ROWS);
    const last = Math.min(total, first + Math.ceil(viewport.height / LIST_ROW_H) + OVERSCAN_ROWS * 2);

    return {
      items: items.slice(first, last),
      padTop: first * LIST_ROW_H,
      padBottom: (total - last) * LIST_ROW_H,
    };
  }, [items, virtualize, scrollTop, viewport.height]);

  const gridWindow = useMemo(() => {
    const total = items.length;
    const cols = Math.max(
      1,
      Math.floor((viewport.width - GRID_PAD * 2 + GRID_GAP) / (GRID_MIN_W + GRID_GAP))
    );
    if (!virtualize || viewport.width === 0 || viewport.height === 0) {
      return { items, padTop: 0, padBottom: 0, cols };
    }

    const rowH = GRID_CELL_H + GRID_GAP;
    const totalRows = Math.ceil(total / cols);
    const firstRow = Math.max(0, Math.floor((scrollTop - GRID_PAD) / rowH) - 2);
    const lastRow = Math.min(totalRows, firstRow + Math.ceil(viewport.height / rowH) + 4);

    return {
      items: items.slice(firstRow * cols, lastRow * cols),
      padTop: firstRow * rowH,
      padBottom: Math.max(0, (totalRows - lastRow) * rowH),
      cols,
    };
  }, [items, virtualize, scrollTop, viewport.height, viewport.width]);

  const emptyNotice = items.length === 0;
  // A search that hides everything is told apart from a folder that really is empty.
  const emptyText = filtered ? t('files.noMatches') : t('files.emptyFolder');

  if (viewMode === 'list') {
    return (
      <div className="fxf-list">
        <div className="fxf-list-header">
          <CheckButton
            checked={items.length > 0 && items.every((i) => selected.has(i.path))}
            label={t('files.selectAll')}
            onToggle={onToggleAll}
          />
          <SortHeader label={t('files.colName')} active={sortBy === 'name'} order={sortOrder} onClick={() => onToggleSort('name')} className="fxf-col-name" />
          <SortHeader label={t('files.colSize')} active={sortBy === 'size'} order={sortOrder} onClick={() => onToggleSort('size')} className="fxf-col-size" />
          <div className={ACTIONS_COL_CLASS}>{COMPACT_ACTIONS ? '' : t('files.colActions')}</div>
        </div>

        {emptyNotice && <div className="fxf-empty" role="status">{emptyText}</div>}

        <Spacer height={listWindow.padTop} className="fxf-spacer" />
        {listWindow.items.map((item) => (
          <FileRow
            key={item.path}
            item={item}
            downloading={downloadingPath === item.path}
            onOpen={onOpen}
            onDownload={onDownload}
            onRename={onRename}
            onDelete={onDelete}
            onMore={onMore}
            selectMode={selectMode}
            selected={selected.has(item.path)}
            onSelect={onSelect}
          />
        ))}
        <Spacer height={listWindow.padBottom} className="fxf-spacer" />
        {sheetItem && (
          <ItemActionSheet
            item={sheetItem}
            downloading={downloadingPath === sheetItem.path}
            onClose={() => setSheetItem(null)}
            onDownload={onDownload}
            onRename={onRename}
            onDelete={onDelete}
          />
        )}
      </div>
    );
  }

  return (
    // While windowing, the column count is fixed to the computed one so the row math matches the layout.
    <div
      className={virtualize ? 'fxf-grid fxf-grid-fixed' : 'fxf-grid'}
      style={virtualize ? ({ '--fxf-cols': gridWindow.cols } as React.CSSProperties) : undefined}
    >
      {emptyNotice && (
        <div className="fxf-full-row fxf-empty">
          {emptyText}
        </div>
      )}
      <Spacer height={gridWindow.padTop} className="fxf-full-row" />
      {gridWindow.items.map((item) => (
        <FileCell
          key={item.path}
          deviceId={deviceId}
          item={item}
          downloading={downloadingPath === item.path}
          onOpen={onOpen}
          onDownload={onDownload}
          onRename={onRename}
          onDelete={onDelete}
          selectMode={selectMode}
          selected={selected.has(item.path)}
          onSelect={onSelect}
        />
      ))}
      <Spacer height={gridWindow.padBottom} className="fxf-full-row" />
    </div>
  );
});
DirectoryView.displayName = 'DirectoryView';

export default DirectoryView;
