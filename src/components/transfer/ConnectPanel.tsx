import React, { useId } from 'react';
import { IpScanField, PrimaryButton } from '../ModalDialog';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './transfer.css';

interface ConnectPanelProps {
  address: string;
  onAddressChange: (address: string) => void;
  sendError: string | null;
  webMode: boolean;
  onScan: () => void;
  onConnect: () => void;
  onToggleWebMode: () => void;
  onDrop: (e: React.DragEvent) => void;
}

/** The idle screen's right half: connect to another device by address or QR code, or switch to web share mode. */
const ConnectPanel: React.FC<ConnectPanelProps> = ({
  address, onAddressChange, sendError, webMode, onScan, onConnect, onToggleWebMode, onDrop,
}) => {
  const labelId = useId();
  return (
    <div className="fx-split-col ftx-connect-col" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <h3 className="ftx-heading">{t('files.transfer.connect')}</h3>
      <div className="ftx-hint">{t('files.transfer.connectHint')}</div>

      {sendError && <div role="alert" className="ftx-send-error">{sendError}</div>}

      <div className="ftx-field-group">
        <IpScanField
          value={address}
          onChange={onAddressChange}
          onScanClick={onScan}
          onEnter={onConnect}
          placeholder={t('files.transfer.peerIp')}
        />
        <PrimaryButton onClick={onConnect} disabled={!address}>
          {t('files.transfer.connectButton')}
        </PrimaryButton>
      </div>

      <div className="ftx-mode-row">
        <span id={labelId} className="ftx-mode-label">{t('files.transfer.webShareMode')}</span>
        <button
          type="button"
          role="switch"
          aria-checked={webMode}
          aria-labelledby={labelId}
          onClick={onToggleWebMode}
          className="ftx-switch"
        >
          <span className="ftx-switch-knob" />
        </button>
      </div>
    </div>
  );
};

export default ConnectPanel;
