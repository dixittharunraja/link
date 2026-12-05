import React, { useId, useState } from 'react';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { t, type MessageKey } from '../../i18n';
import type { ViewMode } from './fileTypes';
import '../../i18n/en/files';
import './files.css';

interface FileToolbarProps {
  currentPath: string | null;
  loading: boolean;
  onBack: () => void;
  onCreateFolder: () => void;
  onUpload: (mode: 'file' | 'directory') => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
}

const UPLOAD_CHOICES: { type: 'file' | 'directory'; label: MessageKey; icon: React.ReactNode }[] = [
  { type: 'file', label: 'files.uploadFiles', icon: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></> },
  { type: 'directory', label: 'files.uploadFolders', icon: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/> },
];

/** Back, New Folder, Upload (files or folders), search, hidden files, and list or icon view. */
const FileToolbar: React.FC<FileToolbarProps> = ({
  currentPath, loading, onBack, onCreateFolder, onUpload, searchQuery, onSearchChange, showHidden, onToggleHidden, viewMode, onViewModeChange,
}) => {
  const [showUploadDropdown, setShowUploadDropdown] = useState(false);
  const menuId = useId();
  // Escape (and Android back) closes the upload menu.
  useEscapeAndBack(() => setShowUploadDropdown(false), showUploadDropdown);
  const disabled = !currentPath || loading;

  return (
    <div className="fxf-toolbar">
      <div className="fxf-toolbar-group">
        <button
          type="button"
          onClick={onBack}
          disabled={disabled}
          title={t('files.backTitle')}
          className="fxf-back-btn"
        >
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="19" y1="12" x2="5" y2="12" />
            <polyline points="12 19 5 12 12 5" />
          </svg>
          {t('common.back')}
        </button>

        <div className="fxf-toolbar-actions">
          <button
            type="button"
            onClick={onCreateFolder}
            disabled={disabled}
            title={t('files.newFolderTitle')}
            className="fxf-primary"
          >
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            {t('files.newFolder')}
          </button>

          <div className="fxf-menu-anchor">
            <button
              onClick={() => {
                if (currentPath && !loading) {
                  setShowUploadDropdown(!showUploadDropdown);
                }
              }}
              type="button"
              disabled={disabled}
              title={t('files.uploadTitle')}
              aria-haspopup="menu"
              aria-expanded={showUploadDropdown}
              aria-controls={showUploadDropdown ? menuId : undefined}
              className="fxf-primary"
            >
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              </svg>
              {t('files.upload')}
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="fxf-chevron">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {showUploadDropdown && currentPath && (
              <>
                <div onClick={() => setShowUploadDropdown(false)} className="fxf-menu-backdrop" />
                <div
                  id={menuId}
                  role="menu"
                  aria-label={t('files.upload')}
                  className="fxf-menu"
                >
                  {UPLOAD_CHOICES.map((item) => (
                    <button
                      type="button"
                      role="menuitem"
                      key={item.type}
                      onClick={() => {
                        setShowUploadDropdown(false);
                        onUpload(item.type);
                      }}
                      className="fxf-menu-item"
                    >
                      <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="fxf-muted-icon">
                        {item.icon}
                      </svg>
                      {t(item.label)}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="fxf-toolbar-right">
        <input
          type="search"
          aria-label={t('files.search')}
          placeholder={t('files.searchPlaceholder')}
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          className="fxf-search"
        />

        <div className="fxf-segmented">
          <button
            type="button"
            onClick={onToggleHidden}
            title={showHidden ? t('files.hideHidden') : t('files.showHidden')}
            aria-label={t('files.showHidden')}
            aria-pressed={showHidden}
            className="fxf-toggle"
          >
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {showHidden ? (
                <>
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </>
              ) : (
                <>
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </>
              )}
            </svg>
          </button>
          {(['list', 'grid'] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              onClick={() => onViewModeChange(mode)}
              title={mode === 'list' ? t('files.listView') : t('files.iconView')}
              aria-label={mode === 'list' ? t('files.listView') : t('files.iconView')}
              aria-pressed={viewMode === mode}
              className="fxf-toggle"
            >
              {mode === 'list' ? (
                <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              ) : (
                <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" />
                  <rect x="14" y="3" width="7" height="7" />
                  <rect x="14" y="14" width="7" height="7" />
                  <rect x="3" y="14" width="7" height="7" />
                </svg>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export default FileToolbar;
