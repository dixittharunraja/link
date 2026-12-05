import React from 'react';
import { t } from '../../i18n';
import type { PeerDevice } from '../../types/peer';
import { DeviceIcon } from '../DeviceIcon';
import { isGuestId, type Member } from './walkieTypes';
import '../../i18n/en/tools';
import '../../i18n/en/walkie';
import './walkie.css';

interface MembersListProps {
  localName: string;
  isMobile: boolean;
  muted: boolean;
  members: Member[];
  peers: Map<string, PeerDevice>;
  /** Present only on the coordinator, the one device that can remove members. */
  onKick?: (member: Member) => void;
  onBlock?: (member: Member) => void;
}

const SelfRow: React.FC<{ name: string; isMobile: boolean; muted: boolean }> = ({ name, isMobile, muted }) => (
  <div className="member-row wt-member wt-member--self">
    <div className="wt-avatar wt-avatar--self">
      <DeviceIcon deviceType={isMobile ? 'phone' : 'desktop'} />
    </div>
    <div className="wt-member-info">
      <span className="wt-member-name wt-member-name--wrap">
        {name}
        <span className="wt-you" aria-label={t('walkie.youLabel')}>
          {t('tools.walkie.you')}
        </span>
      </span>
      <div className="wt-member-status">
        <span aria-hidden="true" className="wt-dot wt-dot--glow" />
        <span className="wt-status-text">{muted ? t('tools.walkie.muted') : t('tools.walkie.speaking')}</span>
      </div>
    </div>
  </div>
);

interface MemberRowProps {
  member: Member;
  deviceType?: string;
  onKick?: (member: Member) => void;
  onBlock?: (member: Member) => void;
}

const MemberRow: React.FC<MemberRowProps> = ({ member, deviceType, onKick, onBlock }) => (
  <div className="member-row wt-member">
    <div className="wt-member-main">
      <div className="wt-avatar">
        <DeviceIcon deviceType={deviceType} />
      </div>
      <div className="wt-member-info">
        <span className="truncate wt-member-name" title={member.name}>
          {member.name}
        </span>
        <div className="wt-member-status">
          <span aria-hidden="true" className="wt-dot" />
          <span className="wt-status-text">{t('tools.connected')}</span>
        </div>
      </div>
    </div>
    {onKick && onBlock && (
      <div className="wt-actions">
        <button
          type="button"
          className="wt-mini-btn wt-mini-btn--kick"
          aria-label={t('tools.kickNamed', { name: member.name })}
          onClick={() => onKick(member)}
        >
          {t('tools.kick')}
        </button>
        <button
          type="button"
          className="wt-mini-btn wt-mini-btn--block"
          aria-label={t('tools.blockNamed', { name: member.name })}
          onClick={() => onBlock(member)}
        >
          {t('tools.block')}
        </button>
      </div>
    )}
  </div>
);

/** This device first, then everyone else in the session. */
export const MembersList: React.FC<MembersListProps> = ({ localName, isMobile, muted, members, peers, onKick, onBlock }) => (
  <div className="wt-members">
    <SelfRow name={localName} isMobile={isMobile} muted={muted} />
    {members.map((m) => (
      <MemberRow
        key={m.deviceId}
        member={m}
        // Guests joined by address are almost always phones.
        deviceType={isGuestId(m.deviceId) ? 'phone' : peers.get(m.deviceId)?.deviceType}
        onKick={onKick}
        onBlock={onBlock}
      />
    ))}
  </div>
);
