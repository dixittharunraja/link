import React, { useEffect, useState } from 'react';
import { errorMessage } from '../../utils/errors';
import type { H264Status } from '../../types/link';
import { t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingRow } from './SettingRow';
import { link } from '../../bridge/link';
import './settings.css';

/**
 * The H.264 video component (Cisco's OpenH264): screen sharing on a PC without a hardware encoder, and the
 * phone webcam. Only a PC asks about it.
 */
export function useH264(enabled = true) {
  const [status, setStatus] = useState<H264Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    link.h264Status().then(setStatus).catch(() => {});
  }, [enabled]);
  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      await link.h264Install();
      setStatus((await link.h264Status()) ?? null);
    } catch (err) {
      setError(errorMessage(err, t('settings.h264.failed')));
    } finally {
      setBusy(false);
    }
  };
  return { status, busy, error, install };
}

/** The H.264 component the virtual webcam and screen sharing need (a PC only), as one row of the "Camera &
 *  video" group. Nothing where it does not apply (h264Status says unsupported). */
export const VideoSection: React.FC<{ h264: ReturnType<typeof useH264> }> = ({ h264 }) => {
  if (!h264.status?.supported) return null;
  return (
    <>
        <SettingRow title={t('settings.h264.title')} description={t('settings.h264.hint')}>
          {h264.status.installed ? (
            <span className="set-installed">{t('settings.h264.installed')}</span>
          ) : (
            <button
              type="button"
              className="set-btn"
              onClick={() => void h264.install()}
              disabled={h264.busy}
              aria-busy={h264.busy}
              aria-label={t('settings.h264.download')}
            >
              {h264.busy ? t('settings.downloading') : t('settings.download')}
            </button>
          )}
        </SettingRow>
        {h264.error && <div role="alert" className="set-error">{h264.error}</div>}
    </>
  );
};
