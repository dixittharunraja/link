import React from 'react';
import { t } from '../../i18n';
import WebAddress from './WebAddress';
import '../../i18n/en/files';
import './transfer.css';

interface ReceivePanelProps {
  webMode: boolean;
  receiving: boolean;
  receiveError: string | null;
  stoppedIdle: boolean;
  qrDataUrl: string | null;
  /** Every address this device answers on, primary first (portalAddresses). */
  addresses: string[];
  /** The address shown under a Link-to-Link code. */
  primaryAddress: string;
  port: number;
  onStart: () => void;
}

/** The idle screen's left half: the receiver's QR code and address, or why it is not running and a way to start it. */
const ReceivePanel: React.FC<ReceivePanelProps> = ({
  webMode, receiving, receiveError, stoppedIdle, qrDataUrl, addresses, primaryAddress, port, onStart,
}) => (
  <div className="fx-split-col ftx-receive">
    <div className="ftx-receive-title">
      {webMode ? t('files.transfer.webPortal') : t('files.transfer.receive')}
    </div>
    <div className="ftx-receive-hint">
      {webMode ? t('files.transfer.webPortalHint') : t('files.transfer.receiveHint')}
    </div>
    {receiveError ? (
      <div role="alert" className="ftx-notice">
        <div className="ftx-notice-text ftx-danger">{t('files.transfer.receiveFailed', { reason: receiveError })}</div>
        <button type="button" onClick={onStart} className="ftx-small-btn">{t('common.retry')}</button>
      </div>
    ) : stoppedIdle ? (
      <div role="status" className="ftx-notice">
        <div className="ftx-notice-text">{t('files.transfer.stoppedIdle')}</div>
        <button type="button" onClick={onStart} className="ftx-small-btn">{t('files.transfer.startAgain')}</button>
      </div>
    ) : !receiving ? (
      <div role="status" className="ftx-notice-text">{t('files.transfer.starting')}</div>
    ) : (
      <div className="ftx-qr-area">
        {qrDataUrl ? (
          <div className="ftx-qr-frame">
            <img src={qrDataUrl} alt={t('files.transfer.qrAlt')} className="ftx-qr-img" />
          </div>
        ) : (
          <div className="ftx-qr-placeholder" />
        )}
        {webMode ? <WebAddress addresses={addresses} port={port} /> : <div className="ftx-ip">{primaryAddress}</div>}
        {webMode && (
          // Browsers do not trust a home-network certificate, so they warn once; the guest should know that is expected.
          <div className="ftx-cert-hint">{t('files.transfer.certHint')}</div>
        )}
      </div>
    )}
  </div>
);

export default ReceivePanel;
