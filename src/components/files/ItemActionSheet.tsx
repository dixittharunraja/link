import React, { useId, useRef } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { formatSize, type FsEntry } from './fileTypes';
import { ICON_DELETE, ICON_DOWNLOAD, ICON_FILE, ICON_FOLDER, ICON_RENAME, ICON_SPINNER } from './fileIcons';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './files.css';

/** The row actions as a bottom sheet, for phones (see COMPACT_ACTIONS). */
const ItemActionSheet: React.FC<{
  item: FsEntry;
  downloading: boolean;
  onClose: () => void;
  onDownload: (item: FsEntry) => void;
  onRename: (item: FsEntry) => void;
  onDelete: (item: FsEntry) => void;
}> = ({ item, downloading, onClose, onDownload, onRename, onDelete }) => {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  // Back and Escape close the sheet; focus moves into it and returns to the row's button afterwards.
  useEscapeAndBack(onClose);
  useDialogFocus(sheetRef);
  const run = (action: (item: FsEntry) => void) => () => { onClose(); action(item); };
  return (
    <div onClick={onClose} className="fxf-sheet-backdrop">
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="fxf-sheet"
      >
        <div className="fxf-sheet-head">
          {item.isDirectory ? ICON_FOLDER : ICON_FILE}
          <div className="fxf-min0">
            <h2 id={titleId} title={item.name} className="fxf-name-text fxf-sheet-title">{item.name}</h2>
            <div className="fxf-sheet-sub">{item.isDirectory ? t('files.folder') : formatSize(item.size)}</div>
          </div>
        </div>
        <button type="button" className="fxf-sheet-row" onClick={run(onDownload)} disabled={downloading}>
          <span className="fxf-sheet-icon fxf-ok">{downloading ? ICON_SPINNER : ICON_DOWNLOAD}</span>
          {item.isDirectory ? t('files.downloadFolder') : t('files.download')}
        </button>
        <button type="button" className="fxf-sheet-row" onClick={run(onRename)}>
          <span className="fxf-sheet-icon fxf-muted">{ICON_RENAME}</span>{t('files.rename')}
        </button>
        <button type="button" className="fxf-sheet-row fxf-danger" onClick={run(onDelete)}>
          <span className="fxf-sheet-icon">{ICON_DELETE}</span>{t('common.delete')}
        </button>
      </div>
    </div>
  );
};

export default ItemActionSheet;
