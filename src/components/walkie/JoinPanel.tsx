import React from 'react';
import { t } from '../../i18n';
import { DialogCard } from '../DialogCard';
import { ConnectingCard, IpScanField, PrimaryButton } from '../ModalDialog';
import { HostActionButtons } from '../AudioListenerRow';
import { PanelError, ParticipantCount } from './SessionControls';
import type { WalkieSession } from './useWalkieSession';
import '../../i18n/en/tools';
import './walkie.css';

interface JoinPanelProps {
  session: WalkieSession;
  participantCount: number;
  onScan: () => void;
  /** The member list and volume, shown once joined. */
  children: React.ReactNode;
}

/** Sessions paired devices announced, each one tap to join. */
const DiscoveredSessions: React.FC<{ session: WalkieSession }> = ({ session }) => {
  const { discovered } = session.state;
  if (discovered.size === 0) return null;
  return (
    <div className="wt-stack">
      {Array.from(discovered.entries()).map(([coordinatorId, info]) => (
        <div key={coordinatorId} className="member-row wt-discovered">
          <span className="wt-discovered-name">{t('tools.walkie.discovered', { name: info.name })}</span>
          <button type="button" className="wt-join-btn" onClick={() => session.joinSession(coordinatorId, info.sessionId)}>
            {t('tools.join')}
          </button>
        </div>
      ))}
    </div>
  );
};

/** Joining by typed or scanned address. */
const JoinByAddress: React.FC<{ session: WalkieSession; onScan: () => void }> = ({ session, onScan }) => {
  const { joinIpInput, setJoinIpInput, joinByAddress } = session;
  return (
    <div className="wt-stack">
      <div className="wt-hint">{t('tools.walkie.joinHint')}</div>
      <IpScanField
        value={joinIpInput}
        onChange={setJoinIpInput}
        onScanClick={onScan}
        onEnter={() => joinByAddress(joinIpInput)}
        placeholder={t('tools.hostIpPlaceholder')}
      />
      <PrimaryButton onClick={() => joinByAddress(joinIpInput)} disabled={!joinIpInput}>
        {t('tools.connect')}
      </PrimaryButton>
    </div>
  );
};

/** The join side of the screen: finding and joining a session, then the joined session itself. */
export const JoinPanel: React.FC<JoinPanelProps> = ({ session, participantCount, onScan, children }) => {
  const { state, joinIpInput, leaveSession, toggleMute } = session;
  const joined = state.inSession && !state.isCoordinator;
  const { guestJoinPhase } = state;
  return (
    <div className="wt-panel">
      {!joined && <div className="wt-heading">{t('tools.joinSession')}</div>}
      {!joined && <DiscoveredSessions session={session} />}
      {!joined && guestJoinPhase === 'idle' && <JoinByAddress session={session} onScan={onScan} />}

      {(guestJoinPhase === 'connecting' || guestJoinPhase === 'waiting-pin') && (
        <DialogCard onCancel={leaveSession} zIndex={2000} ariaLabel={t('tools.connecting')}>
          <ConnectingCard
            targetLabel={joinIpInput}
            phase={guestJoinPhase}
            pin={state.pin}
            onCancel={leaveSession}
            waitingLabel={t('tools.walkie.connecting')}
          />
        </DialogCard>
      )}

      {joined && (
        <div className="wt-joined">
          <div className="wt-joined-header">
            <ParticipantCount count={participantCount} wrap />
            <HostActionButtons
              muted={state.muted}
              onToggleMute={toggleMute}
              leaveLabel={t('tools.walkie.leave')}
              onLeave={leaveSession}
            />
          </div>
          {children}
        </div>
      )}
      <PanelError message={state.error} />
    </div>
  );
};
