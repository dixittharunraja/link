import React, { useRef } from 'react';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { t } from '../../i18n';
import { useQrScanner } from './useQrScanner';
import './dialogs.css';

interface ScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDecoded: (host: string) => void;
  title?: string;
}

// A camera view with a framing square; the camera only runs while it is open (useQrScanner).
export const ScannerModal: React.FC<ScannerModalProps> = ({ open, onClose, onDecoded, title = t('common.qr.scanTitle') }) => {
  const { videoRef, canvasRef, cameraReady, systemScanner, onVideoPlay } = useQrScanner(open, onDecoded, onClose);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeAndBack(onClose, open);
  // Focus moves into the scanner, Tab stays inside it, and focus returns to the opener on close.
  useDialogFocus(dialogRef, open);

  // The system scanner covers the screen with its own camera view.
  if (!open || systemScanner) return null;

  return (
    <div className="popup-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="scanner-modal-title">
      <div ref={dialogRef} tabIndex={-1} className="card modal-dialog-card dlg-scanner-card" onClick={(e) => e.stopPropagation()}>
        <div className="dlg-scanner-head">
          <span id="scanner-modal-title" className="dlg-scanner-title">{title}</span>
          <button onClick={onClose} aria-label={t('common.qr.closeScanner')} className="dlg-scanner-close">
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div className="dlg-scanner-view">
          {!cameraReady && <div className="dlg-scanner-wait">{t('common.qr.startingCamera')}</div>}
          <video
            ref={videoRef}
            className={cameraReady ? 'dlg-scanner-video dlg-scanner-video--ready' : 'dlg-scanner-video'}
            onPlay={onVideoPlay}
            muted
            playsInline
          />
          <canvas ref={canvasRef} className="dlg-hidden" />
          <div className="dlg-scanner-frame">
            {/* Only drawn while frames are being read, so the sweep stops with the camera. */}
            {cameraReady && <div className="dlg-scanner-laser" />}
          </div>
        </div>

        <div className="dlg-scanner-hint">{t('common.qr.alignHint')}</div>
      </div>
    </div>
  );
};
