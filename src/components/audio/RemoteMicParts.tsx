import React from 'react';
import { t } from '../../i18n';
import '../tooltabs/toolTabs.css';
import '../../i18n/en/tools';

interface MicDriverNoticeProps {
  checking: boolean;
  onDownload: () => void;
  onVerify: () => void;
}

/** A PC needs a virtual audio cable before other apps can use the received mic: how to get one. */
export const MicDriverNotice: React.FC<MicDriverNoticeProps> = ({ checking, onDownload, onVerify }) => (
  <div role="alert" className="tt-notice">
    <div className="tt-notice-title">
      <svg className="tt-notice-icon" aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      {t('tools.mic.driverMissing')}
    </div>
    <div className="tt-notice-text">{t('tools.mic.driverHint')}</div>
    <div className="tt-notice-actions">
      <button type="button" className="tt-notice-btn tt-notice-btn--primary" onClick={onDownload}>
        {t('tools.mic.driverDownload')}
      </button>
      <button type="button" className="tt-notice-btn" onClick={onVerify} disabled={checking}>
        {checking ? t('tools.mic.verifying') : t('tools.mic.verify')}
      </button>
    </div>
  </div>
);

/** The phone's QR code with its address under it, for the PC to scan or type. A placeholder until it is drawn. */
export const MicHostQr: React.FC<{ qrDataUrl: string | null; ipAddress?: string }> = ({ qrDataUrl, ipAddress }) => (
  <div className="tt-qr-wrap">
    {qrDataUrl ? (
      <div className="tt-qr-body">
        <div className="tt-qr-frame">
          <img src={qrDataUrl} alt={t('tools.mic.qrAlt')} className="tt-qr-image" />
        </div>
        <div className="tt-qr-address">{ipAddress || t('tools.ipUnknown')}</div>
        <div className="tt-qr-caption">{t('tools.mic.qrSubtitle')}</div>
      </div>
    ) : (
      <div className="tt-qr-placeholder" />
    )}
  </div>
);
