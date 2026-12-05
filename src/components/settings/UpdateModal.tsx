import React, { useState } from 'react';
import { errorMessage } from '../../utils/errors';
import type { UpdateCheckResult } from '../../utils/updater';
import { IS_TV } from '../../utils/platform';
import { formatBytes, t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingsDialog } from './SettingsDialog';
import { pickUpdateAsset } from './updateAsset';
import { link } from '../../bridge/link';
import './settings.css';

interface UpdateModalProps {
  result: UpdateCheckResult;
  isMobile: boolean;
  onClose: () => void;
}

interface DownloadStatus {
  text: string;
  error: boolean;
}

/**
 * Hands a URL to the system (the default browser or package installer). Resolves once the native side has
 * actually opened it and rejects when it refuses, so the caller can say which happened.
 */
async function openUrl(url: string): Promise<void> {
  await link.openExternal(url);
}

const CheckBadge: React.FC<{ large?: boolean; children: React.ReactNode }> = ({ large, children }) => (
  <div className={large ? 'set-badge set-badge-lg' : 'set-badge'}>{children}</div>
);

/** The update check's answer: an error, a newer release to download, or "up to date". */
export const UpdateModal: React.FC<UpdateModalProps> = ({ result, isMobile, onClose }) => {
  const [downloading, setDownloading] = useState(false);
  const [status, setStatus] = useState<DownloadStatus | null>(null);

  const release = result.release;
  const targetAsset = pickUpdateAsset(release?.assets ?? [], { mobile: isMobile, tv: IS_TV });

  const handleDownload = async () => {
    const url = targetAsset?.browser_download_url ?? release?.htmlUrl;
    if (!url) return;
    setDownloading(true);
    setStatus({ text: t(targetAsset ? 'settings.update.starting' : 'settings.update.pageOpening'), error: false });
    try {
      await openUrl(url);
      setStatus({ text: t(targetAsset ? 'settings.update.opened' : 'settings.update.pageOpened'), error: false });
    } catch (err) {
      const reason = errorMessage(err);
      setStatus({ text: t(targetAsset ? 'settings.update.startFailed' : 'settings.update.pageFailed', { reason }), error: true });
    } finally {
      setDownloading(false);
    }
  };

  let body: React.ReactNode;
  if (result.error) {
    body = (
      <div className="set-col">
        <div role="alert" className="set-alert-text">{result.error}</div>
        <div className="set-muted-small">
          {t('settings.update.current')} <strong>{t('settings.versionTag', { version: result.currentVersion })}</strong>
        </div>
      </div>
    );
  } else if (result.hasUpdate) {
    body = (
      <div className="set-update-body">
        <div className="set-update-head">
          <CheckBadge>
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2v14m-5-5l5 5 5-5" />
              <path d="M2 19h20" />
            </svg>
          </CheckBadge>
          <div>
            <div className="set-update-heading">{t('settings.update.available')}</div>
            <div className="set-muted-small">
              {t('settings.versionTag', { version: result.currentVersion })} → <strong>{t('settings.versionTag', { version: result.latestVersion })}</strong>
            </div>
          </div>
        </div>

        {release?.body && <div className="set-notes">{release.body}</div>}

        {targetAsset && (
          <div className="set-package">
            {t('settings.update.package')} <strong>{targetAsset.name}</strong> ({formatBytes(targetAsset.size)})
          </div>
        )}

        {status && (
          <div role={status.error ? 'alert' : 'status'} className={status.error ? 'set-status set-status-error' : 'set-status'}>
            {status.text}
          </div>
        )}

        <div className="set-actions">
          <button type="button" className="set-later" onClick={onClose}>
            {t('settings.update.later')}
          </button>
          <button type="button" className="set-primary set-primary-wide" onClick={() => void handleDownload()} disabled={downloading} aria-busy={downloading}>
            {downloading ? t('settings.downloading') : isMobile ? t('settings.update.downloadApk') : t('settings.update.download')}
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <div className="set-uptodate">
        <CheckBadge large>
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6L9 17l-5-5" />
          </svg>
        </CheckBadge>
        <div>
          <div className="set-update-heading">{t('settings.update.upToDate')}</div>
          <div className="set-latest-line">{t('settings.update.latest', { version: result.currentVersion })}</div>
        </div>
        <button type="button" className="set-primary set-ok" onClick={onClose}>
          {t('common.ok')}
        </button>
      </div>
    );
  }

  return (
    <SettingsDialog title={t('settings.update.title')} onClose={onClose} wide>
      {body}
    </SettingsDialog>
  );
};
