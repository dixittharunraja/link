import React, { useState } from 'react';
import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import { link } from '../../bridge/link';
import '../../i18n/en/tools';
import '../../i18n/en/joystick';

/** The virtual gamepad driver's releases page. Must stay in step with the open_external allow-list. */
const DRIVER_DOWNLOAD_URL = 'https://github.com/ViGEm/ViGEmBus/releases';

interface DriverAlertProps {
  isMobile: boolean;
  driverError: string | null;
  checking: boolean;
  onVerify: () => void;
}

/**
 * Shown when the controller driver is missing: on a computer the ViGEmBus driver (with a download
 * link), on a phone the Shizuku permission that lets Link inject gamepad input.
 */
export const DriverAlert: React.FC<DriverAlertProps> = ({ isMobile, driverError, checking, onVerify }) => {
  const [openError, setOpenError] = useState<string | null>(null);
  const linkApi = link;

  const openDownload = async () => {
    setOpenError(null);
    try {
      if (typeof linkApi.openExternal === 'function') {
        await linkApi.openExternal(DRIVER_DOWNLOAD_URL);
      } else {
        // No native opener (a plain browser build): a new tab is the system browser.
        window.open(DRIVER_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setOpenError(t('joystick.err.openDriverPage', { reason: errorMessage(err), url: DRIVER_DOWNLOAD_URL }));
    }
  };

  const requestShizuku = async () => {
    try {
      await linkApi.requestShizukuPermission();
    } catch (err) {
      toast.error(t('joystick.err.shizuku', { reason: errorMessage(err) }));
    }
  };

  return (
    <div role="alert" className="jo-driver-alert">
      <div className="jo-driver-title">
        <svg aria-hidden="true" className="jo-no-shrink" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
        {isMobile ? t('tools.joy.permissionRequired') : t('tools.joy.driverMissing')}
      </div>
      <div className="jo-driver-body">
        {!isMobile ? t('tools.joy.driverHint')
          : driverError === 'shizuku_not_running' ? t('tools.joy.shizukuNotRunning')
          : t('tools.joy.shizukuRequired')}
      </div>
      {openError && <div className="jo-error">{openError}</div>}
      <div className="jo-driver-actions">
        {isMobile ? (
          <button type="button" className="jo-driver-btn jo-driver-btn--primary" onClick={() => void requestShizuku()}>
            {t('tools.joy.grantShizuku')}
          </button>
        ) : (
          <button type="button" className="jo-driver-btn jo-driver-btn--primary" onClick={() => void openDownload()}>
            {t('tools.joy.driverDownload')}
          </button>
        )}
        <button type="button" className="jo-driver-btn" onClick={onVerify} disabled={checking}>
          {checking ? t('tools.mic.verifying') : t('tools.joy.verify')}
        </button>
      </div>
    </div>
  );
};
