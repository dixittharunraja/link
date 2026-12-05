// The small pieces every "connect to a host" tool screen shares: the address field, the main button and the
// card shown while a connection is being made.
import React from 'react';
import { t } from '../../i18n';
import { IS_TV } from '../../utils/platform';
import { PinDisplayBox } from './PinDisplayBox';
import './dialogs.css';

interface IpScanFieldProps {
  value: string;
  onChange: (v: string) => void;
  onScanClick?: () => void;
  onEnter?: () => void;
  placeholder?: string;
  style?: React.CSSProperties;
}

/** An address field with an embedded scan button. */
export const IpScanField: React.FC<IpScanFieldProps> = ({ value, onChange, onScanClick: scanHandler, onEnter, placeholder = t('common.ipPlaceholder'), style }) => {
  // A TV has no camera to scan with, so the scan button is not offered there.
  const onScanClick = IS_TV ? undefined : scanHandler;
  return (
    <div className="dlg-ipfield" style={style}>
      <input
        type="text"
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onEnter ? (e) => { if (e.key === 'Enter') onEnter(); } : undefined}
        className={`dlg-input dlg-ipfield-input${onScanClick ? ' dlg-ipfield-input--scan' : ''}`}
      />
      {onScanClick && (
        <button onClick={onScanClick} title={t('common.qr.scanTitle')} aria-label={t('common.qr.scan')} className="dlg-ipfield-scan">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
        </button>
      )}
    </div>
  );
};

export const PrimaryButton: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ onClick, disabled, children, style }) => (
  <button onClick={onClick} disabled={disabled} className="dlg-primary-btn" style={style}>
    {children}
  </button>
);

interface ConnectingCardProps {
  targetLabel: string;
  phase: 'connecting' | 'waiting-pin' | string;
  pin?: string | null;
  onCancel: () => void;
  waitingLabel?: string;
}

/** Outbound connection in progress: waiting for the other side, then the PIN to compare. */
export const ConnectingCard: React.FC<ConnectingCardProps> = ({ targetLabel, phase, pin, onCancel, waitingLabel = t('common.connecting.waiting') }) => (
  <div className="dlg-connecting">
    <div className="dlg-connecting-title">{t('common.connecting.to', { name: targetLabel })}</div>

    {phase === 'waiting-pin' && pin ? (
      <>
        <div className="dlg-connecting-note">{t('common.connecting.verifyPin')}</div>
        <PinDisplayBox pin={pin} />
      </>
    ) : (
      <div className="dlg-connecting-note" role="status">{waitingLabel}</div>
    )}

    <button onClick={onCancel} className="dlg-outline-btn dlg-connecting-cancel">
      {t('common.cancel')}
    </button>
  </div>
);
