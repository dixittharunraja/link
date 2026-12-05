import React, { useState } from 'react';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import { checkForUpdates, CURRENT_VERSION, type UpdateCheckResult } from '../../utils/updater';
import { t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingRow, SettingsGroup } from './SettingRow';
import { UpdateModal } from './UpdateModal';
import './settings.css';

const RefreshIcon: React.FC<{ spinning: boolean }> = ({ spinning }) => (
  <svg
    aria-hidden="true"
    focusable="false"
    className={spinning ? 'set-spinning' : undefined}
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polyline points="23 4 23 10 17 10" />
    <polyline points="1 20 1 14 7 14" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  </svg>
);

/** About: this build's version and the update check. */
export const AboutSection: React.FC<{ isMobile: boolean }> = ({ isMobile }) => {
  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);

  const handleCheckUpdate = async () => {
    setChecking(true);
    try {
      setUpdateResult(await checkForUpdates());
    } catch (err) {
      toast.error(t('settings.update.checkFailed', { reason: errorMessage(err) }));
    } finally {
      setChecking(false);
    }
  };

  const checkLabel = checking ? t('settings.update.checking') : t('settings.update.check');

  // The dialog sits outside the card: a card can create a containing block that would trap a fixed overlay.
  return (
    <>
      <SettingsGroup title={t('settings.about')}>
          <SettingRow
            title={
              <span className="set-about-title">
                <span>{t('common.appName')}</span>
                <span className="set-version">{t('settings.versionTag', { version: CURRENT_VERSION })}</span>
              </span>
            }
            description={t('settings.aboutHint')}
          >
            <button
              type="button"
              className={isMobile ? 'set-btn set-check set-check-compact' : 'set-btn set-check'}
              onClick={() => void handleCheckUpdate()}
              disabled={checking}
              aria-busy={checking}
              title={t('settings.update.check')}
              aria-label={checkLabel}
            >
              <RefreshIcon spinning={checking} />
              {!isMobile && checkLabel}
            </button>
            <span className="sr-only" role="status">{checking ? t('settings.update.checking') : ''}</span>
          </SettingRow>
      </SettingsGroup>
      {updateResult && <UpdateModal result={updateResult} isMobile={isMobile} onClose={() => setUpdateResult(null)} />}
    </>
  );
};
