import React from 'react';
import type { PortalFile } from '../../types/link';
import { t } from '../../i18n';
import { AddFilesButtons, StagedFileList } from './StagedFiles';
import '../../i18n/en/files';
import './transfer.css';

interface WebSharePanelProps {
  files: PortalFile[];
  onStop: () => void;
  onPick: (mode: 'file' | 'directory') => void;
  onRemove: (localPath: string) => void;
  onDrop: (e: React.DragEvent) => void;
}

/** The idle screen's right half in web mode: the files a browser can download from the page, and Stop. */
const WebSharePanel: React.FC<WebSharePanelProps> = ({ files, onStop, onPick, onRemove, onDrop }) => (
  <div className="fx-split-col ftx-web-col" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
    <div className="ftx-row-between">
      <h3 className="ftx-heading">{t('files.transfer.shareWithBrowser')}</h3>
      <button type="button" onClick={onStop} title={t('files.transfer.stopWebTitle')} className="ftx-stop-btn">
        <span aria-hidden="true" className="ftx-stop-icon">✕</span>
        {t('files.transfer.stopWeb')}
      </button>
    </div>
    <div className="ftx-hint">{t('files.transfer.webAddHint')}</div>

    <div className="ftx-dropzone ftx-dropzone-web">
      <AddFilesButtons onPick={onPick} />
    </div>

    {files.length > 0 && (
      <div className="ftx-stack">
        <div className="ftx-available">
          <span aria-hidden="true">✓ </span>{t('files.transfer.availableOnPage', { count: files.length })}
        </div>
        <StagedFileList files={files} onRemove={onRemove} />
      </div>
    )}
  </div>
);

export default WebSharePanel;
