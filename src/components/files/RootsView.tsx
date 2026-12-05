import React from 'react';
import type { FsRoot, ViewMode } from './fileTypes';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './files.css';

const DriveIcon: React.FC<{ size: number; className: string }> = ({ size, className }) => (
  <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/>
    <line x1="6" y1="2" x2="6" y2="10"/>
    <line x1="14" y1="2" x2="14" y2="10"/>
    <path d="M8 22V14h8v8"/>
  </svg>
);

/** The device's storage roots (drives, internal storage, SD card), before any folder is open. Each root is a
 *  real button; the list rows keep the .fx-row class tvNav uses to put focus on the first row of a list. */
const RootsView: React.FC<{ roots: FsRoot[]; viewMode: ViewMode; onOpen: (path: string) => void }> = ({ roots, viewMode, onOpen }) => (
  viewMode === 'list' ? (
    <div className="fxf-list">
      <div className="fxf-list-header" aria-hidden="true">
        <div className="fxf-col-name">{t('files.colRoot')}</div>
        <div className="fxf-col-actions">{t('files.colAction')}</div>
      </div>
      {roots.map((root) => (
        <button
          type="button"
          key={root.path}
          className="fx-row btn-reset fxf-row"
          onClick={() => onOpen(root.path)}
          aria-label={t('files.openRoot', { name: root.name })}
        >
          <span className="fxf-name fxf-dir">
            <DriveIcon size={18} className="fxf-icon" />
            <span className="fxf-name-text" title={root.name}>{root.name}</span>
          </span>
          <span className="fxf-col-actions fxf-row-actions fxf-root-action">
            {t('files.open')}
          </span>
        </button>
      ))}
    </div>
  ) : (
    <div className="fxf-roots-grid">
      {roots.map((root) => (
        <button
          type="button"
          key={root.path}
          className="fx-root btn-reset fxf-root-tile"
          onClick={() => onOpen(root.path)}
          aria-label={t('files.openRoot', { name: root.name })}
        >
          <DriveIcon size={32} className="fxf-muted-icon" />
          <span className="truncate fxf-root-name" title={root.name}>
            {root.name}
          </span>
        </button>
      ))}
    </div>
  )
);

export default RootsView;
