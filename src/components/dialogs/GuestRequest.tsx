import React from 'react';
import { t } from '../../i18n';
import { PinDisplayBox } from './PinDisplayBox';
import './dialogs.css';

interface PendingGuestLike {
  connId: string;
  pin: string;
  remoteAddress: string;
  deviceName?: string;
}

type GuestIconType = 'trust' | 'audio' | 'mic' | 'portal' | 'input' | 'presenter' | 'walkie' | 'joystick' | 'default';

const ROUND_CAPS = { strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

// The outline drawn for each kind of request; the svg wrapper is shared.
const ICON_PATHS: Record<GuestIconType, React.ReactNode> = {
  trust: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  joystick: (
    <>
      <rect x="2" y="6" width="20" height="12" rx="6" />
      <path d="M6 12h4m-2-2v4" />
      <circle cx="15" cy="11" r="1" fill="currentColor" />
      <circle cx="18" cy="13" r="1" fill="currentColor" />
    </>
  ),
  audio: (
    <>
      <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
      <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
    </>
  ),
  mic: (
    <>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="23" />
      <line x1="8" y1="23" x2="16" y2="23" />
    </>
  ),
  portal: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />,
  presenter: <polygon points="5 3 19 12 5 21 5 3" />,
  input: (
    <>
      <rect x="5" y="2" width="14" height="20" rx="4" />
      <line x1="12" y1="6" x2="12" y2="10" />
    </>
  ),
  walkie: (
    <>
      <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
      <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
      <circle cx="12" cy="12" r="2" />
      <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
      <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19.1" />
    </>
  ),
  default: (
    <>
      <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
      <line x1="12" y1="18" x2="12.01" y2="18" />
    </>
  ),
};

const GuestIcon: React.FC<{ type: GuestIconType }> = ({ type }) => (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
    {...(type === 'presenter' || type === 'input' ? ROUND_CAPS : {})}
  >
    {ICON_PATHS[type]}
  </svg>
);

interface PendingGuestCardProps {
  guest: PendingGuestLike;
  onAccept: () => void;
  onReject: () => void;
  onBlock?: () => void;
  title?: string;
  subtitle?: string;
  acceptLabel?: string;
  rejectLabel?: string;
  /** The label above the code, when there is one. */
  pinLabel?: string;
  /** Shown instead of the default note when there is no code to compare. */
  note?: string;
  iconType?: GuestIconType;
}

export const PendingGuestCard: React.FC<PendingGuestCardProps> = ({
  guest,
  onAccept,
  onReject,
  onBlock,
  title = t('common.guest.title'),
  subtitle,
  acceptLabel = t('common.guest.accept'),
  rejectLabel = t('common.guest.reject'),
  pinLabel,
  note = t('common.guest.scannedYourCode'),
  iconType = 'default',
}) => {
  const name = guest.deviceName || t('common.guest.unnamed');
  const address = guest.remoteAddress.replace(/^::ffff:/, '');
  return (
    <div className="dlg-guest">
      <div className="dlg-guest-head">
        <div className="dlg-guest-icon">
          <GuestIcon type={iconType} />
        </div>
        <div className="dlg-guest-text">
          <div className="dlg-guest-title">{title}</div>
          <div className="dlg-guest-sub">
            {subtitle ? t('common.guest.withAction', { name, action: subtitle, address }) : t('common.guest.from', { name, address })}
          </div>
        </div>
      </div>

      {guest.pin ? <PinDisplayBox pin={guest.pin} label={pinLabel} /> : <div className="dlg-guest-note">{note}</div>}

      <div className="dlg-guest-actions">
        <button onClick={onReject} className="dlg-outline-btn dlg-guest-reject">
          {rejectLabel}
        </button>
        <button onClick={onAccept} className="dlg-guest-accept">
          {acceptLabel}
        </button>
        {onBlock && (
          <button onClick={onBlock} title={t('common.guest.blockHint')} className="dlg-guest-block">
            {t('common.guest.block')}
          </button>
        )}
      </div>
    </div>
  );
};

export interface PendingGuestsModalProps {
  guests: PendingGuestLike[];
  subtitle?: string;
  title?: string;
  acceptLabel?: string;
  iconType?: GuestIconType;
  onAccept: (connId: string) => void;
  onReject: (connId: string) => void;
  onBlock?: (connId: string) => void;
}

export const PendingGuestsModal: React.FC<PendingGuestsModalProps> = ({
  guests,
  subtitle,
  title,
  acceptLabel,
  iconType,
  onAccept,
  onReject,
  onBlock,
}) => {
  if (!guests || guests.length === 0) return null;
  return (
    <div className="dlg-guests-overlay">
      <div className="dlg-guests-list">
        {guests.map((g) => (
          <div key={g.connId} className="dlg-guests-item">
            <PendingGuestCard
              guest={g}
              title={title}
              subtitle={subtitle}
              acceptLabel={acceptLabel}
              iconType={iconType}
              onAccept={() => onAccept(g.connId)}
              onReject={() => onReject(g.connId)}
              onBlock={onBlock ? () => onBlock(g.connId) : undefined}
            />
          </div>
        ))}
      </div>
    </div>
  );
};
