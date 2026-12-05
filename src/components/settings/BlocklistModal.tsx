import React, { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import type { BlockEntry } from '../../types/link';
import { DeviceIcon } from '../DeviceIcon';
import Spinner from '../shared/Spinner';
import { t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingsDialog } from './SettingsDialog';
import { link } from '../../bridge/link';
import './settings.css';

/** One blocked device or address, with its Unblock button. */
const BlockedEntry: React.FC<{ entry: BlockEntry; onUnblock: (id: string) => void }> = ({ entry, onUnblock }) => {
  // deviceType is known only if it was available at block time (e.g. a rejected pair request); IP-only guest
  // blocks have none and show a generic "Blocked IP" label.
  const isPhone = entry.deviceType === 'phone';
  const isKnownDevice = entry.type === 'device' && !!entry.deviceType;
  const kind = isKnownDevice ? (isPhone ? t('settings.mobileDevice') : t('settings.desktopPc')) : t('settings.blockedIp');
  return (
    <div className="set-entry">
      <div className="set-entry-main">
        <span aria-hidden="true" className="set-entry-icon">
          {isKnownDevice ? (
            <DeviceIcon deviceType={isPhone ? 'phone' : 'pc'} strokeWidth={2} />
          ) : (
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
            </svg>
          )}
        </span>
        <div className="set-min0">
          <div className="truncate set-entry-label" title={entry.label}>{entry.label}</div>
          <div className="set-entry-kind">{kind}</div>
        </div>
      </div>
      <button
        type="button"
        className="set-unblock"
        onClick={() => onUnblock(entry.id)}
        aria-label={t('settings.unblockNamed', { name: entry.label })}
      >
        {t('settings.unblock')}
      </button>
    </div>
  );
};

/** The devices and addresses this device refuses, each of which can be let back in. */
export const BlocklistModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [entries, setEntries] = useState<BlockEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchBlocklist = useCallback(() => {
    if (!link.getBlocklist) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    link
      .getBlocklist()
      .then((list) => setEntries(list || []))
      .catch((err: unknown) => setLoadError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchBlocklist();
  }, [fetchBlocklist]);

  const handleUnblock = (id: string) => {
    if (!link.unblockDevice) return;
    link
      .unblockDevice(id)
      .then((updatedList) => setEntries(updatedList || []))
      .catch((err: unknown) => toast.error(t('settings.unblockFailed', { reason: errorMessage(err) })));
  };

  let body: React.ReactNode;
  if (loading) {
    body = <Spinner />;
  } else if (loadError) {
    body = (
      <div role="alert" className="set-block-error">
        <div className="set-block-error-text">{t('settings.blocklistFailed', { reason: loadError })}</div>
        <button type="button" className="set-btn" onClick={fetchBlocklist}>{t('common.retry')}</button>
      </div>
    );
  } else if (entries.length === 0) {
    body = <div className="set-empty">{t('settings.blocklistEmpty')}</div>;
  } else {
    body = entries.map((entry) => <BlockedEntry key={entry.id} entry={entry} onUnblock={handleUnblock} />);
  }

  return (
    <SettingsDialog title={t('settings.blockedTitle')} onClose={onClose}>
      <div className="set-block-list">{body}</div>
    </SettingsDialog>
  );
};
