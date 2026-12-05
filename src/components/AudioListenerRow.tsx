import React from 'react';
import { t } from '../i18n';
import './tooltabs/toolTabs.css';
import '../i18n/en/tools';

interface AudioListenerRowProps {
  label: string;
  icon?: React.ReactNode;
  iconBg?: string;
  iconColor?: string;
  statusText?: string;
  statusColor?: string;
  onKick?: () => void;
  onBlock?: () => void;
}

export const AudioListenerRow: React.FC<AudioListenerRowProps> = ({
  label,
  icon,
  iconBg = 'rgba(16, 185, 129, 0.1)',
  iconColor = '#10b981',
  statusText,
  statusColor = '#10b981',
  onKick,
  onBlock,
}) => (
  <div className="member-row tt-member">
    <div className="tt-member-main">
      {/* The colours are the caller's (each tool tints its rows), so they stay inline. */}
      <div className="tt-member-avatar" style={{ background: iconBg, color: iconColor }}>
        <span aria-hidden="true" style={{ display: 'contents' }}>{icon}</span>
      </div>
      <div className="tt-member-text">
        <span className="truncate tt-member-name" title={label}>{label}</span>
        <div className="tt-member-status">
          <span aria-hidden="true" className="tt-member-dot" style={{ background: statusColor }} />
          <span>{statusText ?? t('tools.streaming')}</span>
        </div>
      </div>
    </div>
    <div className="tt-member-actions">
      {onKick && (
        <button type="button" className="tt-kick-btn" onClick={onKick} aria-label={t('tools.kickNamed', { name: label })}>
          {t('tools.kick')}
        </button>
      )}
      {onBlock && (
        <button type="button" className="tt-block-btn" onClick={onBlock} aria-label={t('tools.blockNamed', { name: label })}>
          {t('tools.block')}
        </button>
      )}
    </div>
  </div>
);

export interface HostActionButtonsProps {
  muted: boolean;
  onToggleMute: () => void;
  leaveLabel?: string;
  onLeave?: () => void;
}

export const HostActionButtons: React.FC<HostActionButtonsProps> = ({
  muted,
  onToggleMute,
  leaveLabel,
  onLeave,
}) => (
  <div className="tt-host-actions">
    <button type="button" className={muted ? 'tt-mute-btn tt-mute-btn--on' : 'tt-mute-btn'} onClick={onToggleMute}>
      {muted ? t('tools.unmute') : t('tools.mute')}
    </button>
    {onLeave && (
      <button type="button" className="tt-danger-btn tt-danger-btn--medium" onClick={onLeave}>
        {leaveLabel ?? t('tools.endSession')}
      </button>
    )}
  </div>
);

export const HostFooterBar: React.FC<HostActionButtonsProps> = (props) => (
  <div className="tt-host-footer">
    <HostActionButtons {...props} />
  </div>
);
