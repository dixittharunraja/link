import React from 'react';
import { formatBytes, formatPercent, t } from '../../i18n';
import type { TransferProgressInfo } from './useFileTransfers';
import ProgressBar, { progressFraction } from './ProgressBar';
import '../../i18n/en/files';
import './files.css';

/** The active download or upload: name, progress bar, bytes and speed, and Cancel.
 *  The bar is a real progressbar for screen readers. Only the transfer's start is announced (the live
 *  region holds the name, not the byte count), so a reader is not flooded with every progress event. */
const TransferProgress: React.FC<{ progress: TransferProgressInfo; speed: string; onCancel: () => void }> = ({ progress, speed, onCancel }) => {
  const fraction = progressFraction(progress.transferred, progress.total);
  const label = progress.direction === 'download'
    ? t('files.downloading', { name: progress.name })
    : t('files.uploading', { name: progress.name });
  const amounts = { done: formatBytes(progress.transferred), total: formatBytes(progress.total) };
  return (
    <div className="fxf-progress">
      <div className="fxf-progress-head">
        <div role="status" aria-live="polite" className="truncate fxf-progress-name" title={progress.name}>
          {label}
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label={t('files.cancelTransfer', { name: progress.name })}
          className="fxf-progress-cancel"
        >
          {t('common.cancel')}
        </button>
      </div>
      <ProgressBar label={label} fraction={fraction} valueText={formatPercent(fraction)} />
      <div className="fxf-progress-detail">
        {speed ? t('files.progressWithSpeed', { ...amounts, speed }) : t('files.progress', amounts)}
      </div>
    </div>
  );
};

export default TransferProgress;
