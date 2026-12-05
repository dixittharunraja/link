import React, { useEffect, useState } from 'react';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import { startVisibleInterval } from '../../hooks/useVisibleInterval';
import type { TailscaleStatus } from '../../types/link';
import ToggleRow from '../ToggleRow';
import { t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingRow } from './SettingRow';
import { link } from '../../bridge/link';
import { InternetRows } from './InternetRows';
import './settings.css';

// How often the Tailscale status is re-read while the page is visible (it can be started or stopped outside Link).
const STATUS_POLL_MS = 5000;

/**
 * "Use Tailscale when away": reach paired devices through Tailscale when they are not on the LAN. Off by
 * default, because away from the LAN every byte goes over the internet.
 */
export const AwaySection: React.FC<{ isMobile?: boolean }> = ({ isMobile }) => {
  const [remoteOn, setRemoteOn] = useState(false);
  const [tailscale, setTailscale] = useState<TailscaleStatus | null>(null);

  useEffect(() => {
    link.getRemoteTailscaleEnabled().then(setRemoteOn).catch(() => {});
    const refresh = () => {
      link.getTailscaleStatus().then(setTailscale).catch(() => {});
    };
    refresh();
    return startVisibleInterval(refresh, STATUS_POLL_MS);
  }, []);

  const toggleRemote = (on: boolean) => {
    setRemoteOn(on);
    link.setRemoteTailscaleEnabled(on).catch((err: unknown) => {
      setRemoteOn(!on);
      toast.error(t('settings.saveFailed', { reason: errorMessage(err) }));
    });
  };

  const description = tailscale?.running
    ? t(isMobile ? 'settings.tailscaleRunningPhone' : 'settings.tailscaleRunningPc', { ip: tailscale.ip ?? '' })
    : t(isMobile ? 'settings.tailscaleStoppedPhone' : 'settings.tailscaleStoppedPc');

  // Rows only; the Settings page puts them in its "Network & privacy" group.
  return (
    <>
      <InternetRows />
      <ToggleRow title={t('settings.tailscale')} description={t('settings.tailscaleHint')} checked={remoteOn} onChange={toggleRemote} />
      {remoteOn && (
        <SettingRow title={t('settings.tailscaleStatus')} description={description}>
          <span role="status" className="set-strong">{tailscale?.running ? t('settings.ready') : t('settings.notRunning')}</span>
        </SettingRow>
      )}
    </>
  );
};
