import React from 'react';
import { COMPACT_ACTIONS } from './fileTypes';
import { ICON_DELETE, ICON_DOWNLOAD, ICON_SPINNER } from './fileIcons';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './files.css';

interface SelectionBarProps {
  count: number;
  downloading: boolean;
  onCancel: () => void;
  onDownload: () => void;
  onDelete: () => void;
}

// On a phone the actions are icons only.
const ACTION_CLASS = COMPACT_ACTIONS ? 'fxf-selection-btn fxf-compact' : 'fxf-selection-btn';

/**
 * Actions for the ticked items. Select all lives on the list header's check box. On a phone the actions
 * are icons, so the bar stays on one line.
 */
const SelectionBar: React.FC<SelectionBarProps> = ({ count, downloading, onCancel, onDownload, onDelete }) => (
  <div className="fxf-selection">
    <button
      type="button"
      onClick={onCancel}
      title={t('files.cancelSelection')}
      aria-label={t('files.cancelSelection')}
      className="fxf-selection-btn fxf-selection-cancel"
    >
      <span aria-hidden="true">✕</span>
    </button>
    <span role="status" className="fxf-selection-count">
      {t('files.selectedCount', { count })}
    </span>
    <button
      type="button"
      onClick={onDownload}
      disabled={downloading}
      title={t('files.downloadSelected')}
      aria-label={t('files.downloadSelected')}
      className={`${ACTION_CLASS} fxf-selection-dl`}
    >
      {downloading ? ICON_SPINNER : ICON_DOWNLOAD}{!COMPACT_ACTIONS && t('files.download')}
    </button>
    <button
      type="button"
      onClick={onDelete}
      title={t('files.deleteSelected')}
      aria-label={t('files.deleteSelected')}
      className={`${ACTION_CLASS} fxf-selection-delete`}
    >
      {ICON_DELETE}{!COMPACT_ACTIONS && t('common.delete')}
    </button>
  </div>
);

export default SelectionBar;
