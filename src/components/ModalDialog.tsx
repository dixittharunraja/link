import React, { useRef } from 'react';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { formatNumber, t } from '../i18n';
import { PinDisplayBox } from './dialogs/PinDisplayBox';
import './dialogs/dialogs.css';

// The pairing and tool screens import their shared pieces from here; they live in ./dialogs.
export { ScannerModal } from './dialogs/ScannerModal';
export { IpScanField, PrimaryButton, ConnectingCard } from './dialogs/ConnectFields';
export { PendingGuestCard, PendingGuestsModal, type PendingGuestsModalProps } from './dialogs/GuestRequest';

export interface ModalDialogProps {
  type?: 'info' | 'confirm' | 'pin' | 'speed-test';
  title: string;
  message?: string;
  pin?: string;
  speedTestResults?: {
    latencyMs: number;
    uploadSpeedMbps: number;
    downloadSpeedMbps: number;
  };
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  // Optional so a dialog can offer only Cancel (e.g. a pairing PIN, which completes on its own).
  onConfirm?: () => void;
  onCancel?: () => void;
}

const SpeedCell: React.FC<{ label: string; value: number; unit: string; tone?: 'up' | 'down' }> = ({ label, value, unit, tone }) => (
  <div className="dlg-speed-cell">
    <span className="dlg-speed-label">{label}</span>
    <span className={tone ? `dlg-speed-value dlg-speed-value--${tone}` : 'dlg-speed-value'}>
      {formatNumber(value)} <span className="dlg-speed-unit">{unit}</span>
    </span>
  </div>
);

const ModalDialog: React.FC<ModalDialogProps> = ({
  type = 'info',
  title,
  message,
  pin,
  speedTestResults,
  confirmLabel = t('common.ok'),
  cancelLabel = t('common.cancel'),
  isDestructive = false,
  onConfirm,
  onCancel,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // Escape and Android back close the dialog.
  useEscapeAndBack(onCancel || onConfirm);
  // Focus moves into the dialog, Tab stays inside it, and focus goes back to the opener on close.
  useDialogFocus(dialogRef);

  return (
    <div
      className="popup-overlay"
      onClick={onCancel || onConfirm}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-dialog-title"
    >
      <div ref={dialogRef} tabIndex={-1} className="card modal-dialog-card" onClick={(e) => e.stopPropagation()}>
        <h2 id="modal-dialog-title" className="dlg-title">
          {title}
        </h2>

        {message && <div className="dlg-message">{message}</div>}

        {type === 'pin' && pin && <PinDisplayBox pin={pin} label={t('common.pin.confirmMatches')} />}

        {type === 'speed-test' && speedTestResults && (
          <div className="dlg-speed" role="group" aria-label={t('common.speedResults')}>
            <SpeedCell label={t('common.speedLatency')} value={speedTestResults.latencyMs} unit={t('common.unitMs')} />
            <SpeedCell label={t('common.speedUpload')} value={speedTestResults.uploadSpeedMbps} unit={t('common.unitMbps')} tone="up" />
            <SpeedCell label={t('common.speedDownload')} value={speedTestResults.downloadSpeedMbps} unit={t('common.unitMbps')} tone="down" />
          </div>
        )}

        <div className="dlg-actions">
          {onCancel && (
            <button onClick={onCancel} className="dlg-btn-secondary">
              {cancelLabel}
            </button>
          )}
          {onConfirm && (
            <button onClick={onConfirm} className={isDestructive ? 'dlg-btn-primary dlg-btn-danger' : 'dlg-btn-primary'}>
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ModalDialog;
