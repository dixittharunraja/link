import React from 'react';
import { t } from '../../i18n';
import { PrimaryButton } from '../ModalDialog';
import { SessionHostQr } from '../SessionHostQr';
import { HostFooterBar } from '../AudioListenerRow';
import { PanelError, ParticipantCount } from './SessionControls';
import type { WalkieSession } from './useWalkieSession';
import '../../i18n/en/tools';
import './walkie.css';

interface HostPanelProps {
  session: WalkieSession;
  participantCount: number;
  qrDataUrl: string | null;
  ipAddress?: string;
  /** The member list and volume, shown while hosting. */
  children: React.ReactNode;
}

/** The host side of the screen: starting a session, then the QR code, members and controls while hosting. */
export const HostPanel: React.FC<HostPanelProps> = ({ session, participantCount, qrDataUrl, ipAddress, children }) => {
  const { state, startSession, leaveSession, toggleMute } = session;
  const hosting = state.inSession && state.isCoordinator;
  if (!hosting) {
    return (
      <div className="wt-panel">
        <div className="wt-heading">{t('tools.hostSession')}</div>
        <div className="wt-hint">{t('tools.walkie.hostHint')}</div>
        <PrimaryButton onClick={startSession}>{t('tools.startSession')}</PrimaryButton>
        <PanelError message={state.hostError} />
      </div>
    );
  }
  return (
    <div className="wt-panel">
      <SessionHostQr
        qrDataUrl={qrDataUrl}
        ipAddress={ipAddress}
        altText={t('tools.walkie.qrAlt')}
        subtitle={t('tools.walkie.qrSubtitle')}
      />
      <div className="wt-divider wt-divider--spaced" />
      <div className="wt-hosting">
        <ParticipantCount count={participantCount} />
        {children}
        <PanelError message={state.hostError} small />
      </div>
      <HostFooterBar muted={state.muted} onToggleMute={toggleMute} leaveLabel={t('tools.endSession')} onLeave={leaveSession} />
    </div>
  );
};
