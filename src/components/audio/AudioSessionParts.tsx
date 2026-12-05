import React from 'react';
import { formatNumber, t } from '../../i18n';
import { IpScanField, PendingGuestsModal, PrimaryButton } from '../ModalDialog';
import { answerGuest, type PendingAudioGuest } from './audioActions';
import type { PairedSession } from '../../types/peer';
import '../tooltabs/toolTabs.css';
import '../../i18n/en/tools';

// Pieces the Audio Sink and Remote Mic tools share: both have a listener side (join by address or a paired
// session, then a receiving view) and a host side.

/** A paragraph of a tool page: a title, a hint, or a fine-print note. */
export const ToolText: React.FC<{ kind: 'title' | 'hint' | 'note'; children: React.ReactNode }> = ({ kind, children }) => (
  <div className={`tt-${kind}`}>{children}</div>
);

/** An error under a form or list, announced as it appears. */
export const ToolError: React.FC<{ message: string | null; small?: boolean }> = ({ message, small = false }) =>
  message ? <div role="alert" className={small ? 'tt-error tt-error--small' : 'tt-error'}>{message}</div> : null;

interface PairedSessionListProps {
  sessions: Map<string, PairedSession>;
  describe: (session: PairedSession) => string;
  joinLabel: string;
  onJoin: (session: PairedSession) => void;
}

/** Sessions hosted by paired devices, each joinable with one tap (pairing already decided the trust). */
export const PairedSessionList: React.FC<PairedSessionListProps> = ({ sessions, describe, joinLabel, onJoin }) => {
  if (sessions.size === 0) return null;
  return (
    <div className="tt-list">
      {Array.from(sessions.values()).map((s) => (
        <div key={s.deviceId} className="peer-row tt-session-row">
          <span className="tt-session-name">{describe(s)}</span>
          <button type="button" className="tt-small-btn" onClick={() => onJoin(s)}>{joinLabel}</button>
        </div>
      ))}
    </div>
  );
};

interface JoinByAddressProps {
  hint: string;
  value: string;
  onChange: (value: string) => void;
  onScan: () => void;
  onJoin: () => void;
}

/** The host's address, typed or scanned from its QR code, and Connect. */
export const JoinByAddress: React.FC<JoinByAddressProps> = ({ hint, value, onChange, onScan, onJoin }) => (
  <div className="tt-list">
    <ToolText kind="hint">{hint}</ToolText>
    <IpScanField value={value} onChange={onChange} onScanClick={onScan} onEnter={onJoin} placeholder={t('tools.hostIpPlaceholder')} />
    <PrimaryButton onClick={onJoin} disabled={!value}>{t('tools.connect')}</PrimaryButton>
  </div>
);

interface ReceivingHeaderProps {
  label: string;
  /** A green "live" dot before the label. */
  live?: boolean;
  onDisconnect: () => void;
}

/** While receiving: what is playing, and Disconnect. */
export const ReceivingHeader: React.FC<ReceivingHeaderProps> = ({ label, live = false, onDisconnect }) => (
  <div className="tt-receiving">
    <div role="status" className="tt-receiving-status">
      {live && <div aria-hidden="true" className="tt-live-dot" />}
      <div className="tt-receiving-label">{label}</div>
    </div>
    <button type="button" className="tt-danger-btn" onClick={onDisconnect}>{t('tools.disconnect')}</button>
  </div>
);

interface VolumeSliderProps {
  value: number;
  /** Above 1 boosts a quiet source (the native player applies the gain). */
  max: number;
  onChange: (value: number) => void;
  /** Shows the level as a percentage beside the slider. */
  showValue?: boolean;
}

/** The playback level of a received stream. */
export const VolumeSlider: React.FC<VolumeSliderProps> = ({ value, max, onChange, showValue = false }) => {
  const percent = formatNumber(value, { style: 'percent', maximumFractionDigits: 0 });
  return (
    <div className="tt-volume">
      <span className="tt-volume-label" aria-hidden="true">{t('tools.volume')}</span>
      <input
        type="range"
        className="tt-volume-slider"
        aria-label={t('tools.volume')}
        aria-valuetext={percent}
        min={0}
        max={max}
        step={0.05}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      {showValue && <span className="tt-volume-value">{percent}</span>}
    </div>
  );
};

type GuestAnswer = (connId: string) => Promise<unknown> | undefined;

interface GuestRequestsProps {
  guests: PendingAudioGuest[];
  setGuests: React.Dispatch<React.SetStateAction<PendingAudioGuest[]>>;
  iconType: 'audio' | 'mic';
  title: string;
  subtitle: string;
  accept: GuestAnswer;
  reject: GuestAnswer;
  block: GuestAnswer;
}

/** Guests asking to join the hosted session: each answer removes the request, and a failed one is shown. */
export const GuestRequests: React.FC<GuestRequestsProps> = ({ guests, setGuests, iconType, title, subtitle, accept, reject, block }) => (
  <PendingGuestsModal
    guests={guests}
    title={title}
    iconType={iconType}
    subtitle={subtitle}
    onAccept={(connId) => answerGuest(accept, connId, setGuests)}
    onReject={(connId) => answerGuest(reject, connId, setGuests)}
    onBlock={(connId) => answerGuest(block, connId, setGuests)}
  />
);
