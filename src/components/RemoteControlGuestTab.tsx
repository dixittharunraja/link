import React from 'react';
import { t } from '../i18n';
import { GuestConnectColumn, GuestHostColumn, GuestJoinDialogs, GuestPendingModal, GuestRow } from './InputGuestParts';
import { endGuestSafely } from './remoteView/endGuestSafely';
import { useHostQrCode } from '../utils/qr';
import { INPUT_GUEST_PORT } from '../utils/ports';
import { useInputGuestSession } from '../hooks/useInputGuestSession';
import { link } from '../bridge/link';
import '../i18n/en/tools';
import '../i18n/en/remote';
import './remoteView/guest.css';

interface RemoteControlGuestTabProps {
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
  onLaunchViewer?: (hostDeviceType?: string) => void;
}

// Also stops this PC's own stream, which telling the phone to stop does not end.
const stopPaired = async (deviceId: string) => {
  await link.sendRemoteControlSignal(deviceId, { type: 'stop' });
};

const ScreenIcon: React.FC = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
);

// Either device can host (show its screen to whoever joins by address and PIN) and either can be the
// viewer. Unlike the Remote Control of a paired device, nothing is trusted or remembered; a paired
// device simply is not asked for a PIN.
const RemoteControlGuestTab: React.FC<RemoteControlGuestTabProps> = ({ localIdentity, onLaunchViewer }) => {
  const qrDataUrl = useHostQrCode(true, localIdentity, INPUT_GUEST_PORT);
  // The phone hosts too, so the server that admits guests has to be running.
  const session = useInputGuestSession({
    mode: 'remotecontrol',
    joinName: t('remote.rc.joinName'),
    localDeviceName: localIdentity?.deviceName,
    startHost: true,
    onAdmitted: (_target, hostDeviceType) => onLaunchViewer?.(hostDeviceType),
  });
  const admittedGuest = session.activeGuest;

  return (
    <div className="ig-stack">
      {/* The device currently controlling this screen */}
      {admittedGuest && (
        <div className="ig-guest-slot">
          <GuestRow
            label={admittedGuest.name || t('remote.rc.unnamedGuest')}
            statusText={t('tools.rc.controlling')}
            icon={<ScreenIcon />}
            onEnd={(block) => endGuestSafely(() => session.endGuest(admittedGuest, block, { stopPaired, kickPairedOnBlock: true }))}
          />
        </div>
      )}

      {/* Two columns: host this screen, or connect to another device */}
      <div className="fx-split-container">
        <div className="fx-split">
          <GuestHostColumn
            qrDataUrl={qrDataUrl}
            ipAddress={localIdentity?.ipAddress}
            hint={t('tools.rc.hostHint')}
            alt={t('remote.rc.hostQrAlt')}
          />

          <div className="fx-split-divider" />

          <GuestConnectColumn
            session={session}
            title={t('tools.rc.controlOther')}
            hint={t('tools.rc.joinHint')}
            placeholder={t('tools.rc.targetPlaceholder')}
          />
        </div>
      </div>

      <GuestJoinDialogs session={session} waitingLabel={t('tools.connectingComputer')} />

      <GuestPendingModal
        session={session}
        title={t('tools.rc.requestTitle')}
        iconType="input"
        subtitle={t('tools.rc.requestSubtitle')}
      />
    </div>
  );
};

export default RemoteControlGuestTab;
