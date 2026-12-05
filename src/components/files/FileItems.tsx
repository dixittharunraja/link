import React from 'react';
import FileThumbnail from './FileThumbnail';
import { COMPACT_ACTIONS, formatSize, type FsEntry } from './fileTypes';
import { ICON_DELETE, ICON_DOWNLOAD, ICON_FILE, ICON_FOLDER, ICON_FOLDER_LG, ICON_MORE, ICON_RENAME, ICON_SPINNER } from './fileIcons';
import { useItemPress } from './useItemPress';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './files.css';

/** The actions column of the list (header, rows and the spacer kept while selecting), narrower on a phone. */
export const ACTIONS_COL_CLASS = COMPACT_ACTIONS ? 'fxf-col-actions fxf-compact' : 'fxf-col-actions';

/** What a row or tile is called for screen readers: its name and what activating it does. */
const itemLabel = (item: FsEntry) => item.isDirectory
  ? t('files.folderItem', { name: item.name })
  : t('files.fileItem', { name: item.name, size: formatSize(item.size) });

const SelectBox: React.FC<{ checked: boolean }> = ({ checked }) => (
  <span aria-hidden="true" className={checked ? 'fxf-check-box fxf-checked' : 'fxf-check-box'}>
    {checked && (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12" />
      </svg>
    )}
  </span>
);

/** A tick box as a real checkbox; `corner` pins it to a tile's top-left corner. */
export const CheckButton: React.FC<{ checked: boolean; label: string; onToggle: () => void; corner?: boolean }> = ({ checked, label, onToggle, corner }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={checked}
    aria-label={label}
    onClick={(e) => { e.stopPropagation(); onToggle(); }}
    className={corner ? 'fxf-check-btn fxf-check-corner' : 'fxf-check-btn'}
  >
    <SelectBox checked={checked} />
  </button>
);

interface ItemProps {
  item: FsEntry;
  downloading: boolean;
  onOpen: (item: FsEntry) => void;
  onDownload: (item: FsEntry) => void;
  onRename: (item: FsEntry) => void;
  onDelete: (item: FsEntry) => void;
  onMore?: (item: FsEntry) => void;
  selectMode?: boolean;
  selected?: boolean;
  onSelect?: (item: FsEntry) => void;
}

type ItemActionProps = Pick<ItemProps, 'item' | 'downloading' | 'onDownload' | 'onRename' | 'onDelete'>;

/** Download, Rename and Delete for one item. A tile's buttons stop the click so it does not open the tile too. */
const ItemActions: React.FC<ItemActionProps & { stopClicks?: boolean }> = ({ item, downloading, onDownload, onRename, onDelete, stopClicks }) => {
  const run = (action: (item: FsEntry) => void) => (e: React.MouseEvent) => {
    if (stopClicks) e.stopPropagation();
    action(item);
  };
  return (
    <>
      <button
        type="button"
        onClick={run(onDownload)}
        disabled={downloading}
        title={item.isDirectory ? t('files.downloadFolder') : t('files.downloadFile')}
        aria-label={t('files.downloadNamed', { name: item.name })}
        className="fxf-icon-btn fxf-btn-dl"
      >
        {downloading ? ICON_SPINNER : ICON_DOWNLOAD}
      </button>
      <button type="button" onClick={run(onRename)} title={t('files.rename')} aria-label={t('files.renameNamed', { name: item.name })} className="fxf-icon-btn fxf-btn-rename">{ICON_RENAME}</button>
      <button type="button" onClick={run(onDelete)} title={t('common.delete')} aria-label={t('files.deleteNamed', { name: item.name })} className="fxf-icon-btn fxf-btn-delete">{ICON_DELETE}</button>
    </>
  );
};

// Memoized so a scroll frame reconciles only the rows that entered or left the window.
export const FileRow = React.memo<ItemProps>(({ item, downloading, onOpen, onDownload, onRename, onDelete, onMore, selectMode, selected, onSelect }) => {
  const press = useItemPress(item, !!selectMode, onOpen, onSelect);
  return (
  // The row takes mouse clicks and long presses anywhere on it; the name is its button for the keyboard, the
  // D-pad and screen readers (a button cannot contain the row's other buttons).
  <div className={selected ? 'fx-row fxf-row fxf-row-selected' : 'fx-row fxf-row'} data-tv-skip {...press}>
    {onSelect && <CheckButton checked={!!selected} label={t('files.selectItem', { name: item.name })} onToggle={() => onSelect(item)} />}
    <button
      type="button"
      data-item-main
      data-tv-item
      className={item.isDirectory ? 'fxf-name fxf-dir fxf-item-main' : 'fxf-name fxf-item-main'}
      aria-label={itemLabel(item)}
      aria-pressed={selectMode ? !!selected : undefined}
    >
      {item.isDirectory ? ICON_FOLDER : ICON_FILE}
      <span className="fxf-name-text" title={item.name}>{item.name}</span>
    </button>

    <div className="fxf-size">{item.isDirectory ? '--' : formatSize(item.size)}</div>

    {selectMode ? (
      // Keeps the size column aligned with the header while the actions are hidden.
      <div className={ACTIONS_COL_CLASS} />
    ) : onMore ? (
      <div className={`${ACTIONS_COL_CLASS} fxf-row-actions`}>
        <button type="button" onClick={() => onMore(item)} title={t('files.moreActions')} aria-label={t('files.actionsFor', { name: item.name })} className="fxf-icon-btn fxf-btn-more">
          {downloading ? ICON_SPINNER : ICON_MORE}
        </button>
      </div>
    ) : (
    <div className="fxf-col-actions fxf-row-actions">
      <ItemActions item={item} downloading={downloading} onDownload={onDownload} onRename={onRename} onDelete={onDelete} />
    </div>
    )}
  </div>
  );
});
FileRow.displayName = 'FileRow';

export const FileCell = React.memo<ItemProps & { deviceId: string }>(
  ({ deviceId, item, downloading, onOpen, onDownload, onRename, onDelete, selectMode, selected, onSelect }) => {
    const press = useItemPress(item, !!selectMode, onOpen, onSelect);
    return (
    <div className={selected ? 'fx-cell fxf-cell fxf-cell-selected' : 'fx-cell fxf-cell'} data-tv-skip {...press}>
      {onSelect && (
        <CheckButton checked={!!selected} label={t('files.selectItem', { name: item.name })} onToggle={() => onSelect(item)} corner />
      )}
      <button
        type="button"
        data-item-main
        data-tv-item
        className="fxf-cell-main fxf-item-main"
        aria-label={itemLabel(item)}
        aria-pressed={selectMode ? !!selected : undefined}
      >
        <div className="fxf-cell-thumb">
          {item.isDirectory ? ICON_FOLDER_LG : <FileThumbnail deviceId={deviceId} item={item} />}
        </div>
        <div className={item.isDirectory ? 'fxf-cell-name fxf-dir' : 'fxf-cell-name'} title={item.name}>{item.name}</div>
        <div className="fxf-cell-size">{item.isDirectory ? t('files.folder') : formatSize(item.size)}</div>
      </button>

      {!selectMode && <div className="fx-cell-actions fxf-cell-actions">
        <ItemActions item={item} downloading={downloading} onDownload={onDownload} onRename={onRename} onDelete={onDelete} stopClicks />
      </div>}
    </div>
    );
  }
);
FileCell.displayName = 'FileCell';
