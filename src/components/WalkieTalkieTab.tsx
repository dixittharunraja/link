import React, { useEffect, useState } from 'react';
import { t } from '../i18n';
import { ScannerModal, PendingGuestsModal } from './ModalDialog';
import type { PeerDevice } from '../types/peer';
import { useHostQrCode } from '../utils/qr';
import { WALKIE_TALKIE_PORT } from '../utils/ports';
import { useWalkieSession } from './walkie/useWalkieSession';
import { JoinPanel } from './walkie/JoinPanel';
import { HostPanel } from './walkie/HostPanel';
import { MembersList } from './walkie/MembersList';
import { VolumeSlider } from './walkie/SessionControls';
import '../i18n/en/tools';
import './walkie/walkie.css';

interface WalkieTalkieTabProps {
  peers: Map<string, PeerDevice>;
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[] };
  isMobile: boolean;
  /** Called whenever inSession changes, for the Tools tab's "Active in background" badge. There
   *  is no native session to poll, so the state is pushed instead. */
  onSessionActiveChange?: (active: boolean) => void;
}

/** Group voice over the local network. The session logic lives in useWalkieSession; see walkieTypes.ts
 *  for how hosting and mixing work. */
const WalkieTalkieTab: React.FC<WalkieTalkieTabProps> = ({ peers, localIdentity, isMobile, onSessionActiveChange }) => {
  const session = useWalkieSession({ peers, localIdentity, isMobile });
  const { state } = session;
  const [showScannerModal, setShowScannerModal] = useState(false);
  const hosting = state.inSession && state.isCoordinator;
  const joined = state.inSession && !state.isCoordinator;
  const qrDataUrl = useHostQrCode(hosting, localIdentity, WALKIE_TALKIE_PORT);

  useEffect(() => {
    onSessionActiveChange?.(state.inSession);
  }, [state.inSession, onSessionActiveChange]);

  // This device plus the others. A joiner always counts the host, even before the list arrives.
  const participantCount = 1 + Math.max(state.members.length, joined ? 1 : 0);

  const sessionView = (
    <>
      <MembersList
        localName={localIdentity.deviceName}
        isMobile={isMobile}
        muted={state.muted}
        members={state.members}
        peers={peers}
        onKick={hosting ? session.kickMember : undefined}
        onBlock={hosting ? session.blockMember : undefined}
      />
      <VolumeSlider volume={session.volume} onChange={session.setVolume} />
    </>
  );

  const handleDecodedHost = (rawText: string) => {
    setShowScannerModal(false);
    session.joinByAddress(rawText);
  };

  return (
    <div className="wt-root">
      {!hosting && (
        <JoinPanel session={session} participantCount={participantCount} onScan={() => setShowScannerModal(true)}>
          {sessionView}
        </JoinPanel>
      )}

      {/* Join and host sections are both shown while idle, separated by a divider. */}
      {!hosting && !joined && <div className="wt-divider" />}

      {!joined && (
        <HostPanel session={session} participantCount={participantCount} qrDataUrl={qrDataUrl} ipAddress={localIdentity.ipAddress}>
          {sessionView}
        </HostPanel>
      )}

      <ScannerModal
        open={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onDecoded={handleDecodedHost}
        title={t('tools.scanSessionQr')}
      />

      <PendingGuestsModal
        guests={state.pendingGuests}
        title={t('tools.walkie.requestTitle')}
        iconType="walkie"
        subtitle={t('tools.walkie.requestSubtitle')}
        onAccept={(connId) => {
          const g = state.pendingGuests.find((pg) => pg.connId === connId);
          if (g) session.acceptGuestJoin(g.connId, g.remoteAddress, g.deviceName);
        }}
        onReject={session.rejectGuestJoin}
        onBlock={session.blockGuestJoin}
      />
    </div>
  );
};

export default WalkieTalkieTab;
