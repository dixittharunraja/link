import React from 'react';
import type { PortalFile } from '../../types/link';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './transfer.css';

/** Add files / Add folder. `compact` is the smaller pair inside a connected session's drop zone. */
export const AddFilesButtons: React.FC<{ onPick: (mode: 'file' | 'directory') => void; compact?: boolean }> = ({ onPick, compact }) => {
  const className = compact ? 'ftx-add-btn ftx-compact' : 'ftx-add-btn';
  return (
    <div className="ftx-btn-row">
      <button type="button" onClick={() => onPick('file')} className={className}>{t('files.transfer.addFiles')}</button>
      <button type="button" onClick={() => onPick('directory')} className={className}>{t('files.transfer.addFolder')}</button>
    </div>
  );
};

/** The files this device offers, each with a Remove button. `session` is the taller list of a connected session. */
export const StagedFileList: React.FC<{ files: PortalFile[]; onRemove: (localPath: string) => void; session?: boolean }> = ({ files, onRemove, session }) => (
  <div className={session ? 'ftx-file-box ftx-session-box' : 'ftx-file-box'}>
    {files.map((f) => (
      <div key={f.localPath} className="ftx-file-item">
        <span className="truncate ftx-file-name" title={f.relPath}>{f.relPath}</span>
        <button
          type="button"
          onClick={() => onRemove(f.localPath)}
          aria-label={t('files.transfer.removeNamed', { name: f.relPath })}
          className="ftx-remove-btn"
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>
    ))}
  </div>
);
