import React from 'react';
import { t } from '../i18n';
import { GuestConnectColumn, GuestHostColumn, GuestJoinDialogs, GuestJoinForm, GuestPendingModal, GuestRow } from './InputGuestParts';
import { endGuestSafely } from './remoteView/endGuestSafely';
import { useHostQrCode } from '../utils/qr';
import { INPUT_GUEST_PORT } from '../utils/ports';
import { useInputGuestSession } from '../hooks/useInputGuestSession';
import { FEATURE_ICONS } from '../utils/featureIcons';
import '../i18n/en/tools';
import '../i18n/en/remote';
import './remoteView/guest.css';

const ExtendIcon = FEATURE_ICONS.extendScreen;

interface ExtendScreenTabProps {
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
  /** Extend a computer joined by address and PIN, nothing paired. */
  onLaunchGuest?: (hostDeviceType?: string) => void;
}

// Laid out like Remote Input, for unpaired devices only: a paired device is extended (and ended) from
// its device panel. A computer shows its QR code and the devices extending it, and can itself extend
// another computer; a phone joins a computer by its address and PIN, nothing trusted or remembered. Only
// a computer can be extended: it makes an extra monitor for each device that joins, and that device
// shows and controls it.
const ExtendScreenTab: React.FC<ExtendScreenTabProps> = ({ localIdentity, isMobile, onLaunchGuest }) => {
  // A phone cannot be extended, so only a computer shows its address to join.
  const qrDataUrl = useHostQrCode(!isMobile, localIdentity, INPUT_GUEST_PORT);
  // How this device is named to the computer it joins, and how a nameless guest is shown and blocked.
  const guestName = t('remote.ext.joinName');
  const session = useInputGuestSession({
    mode: 'extendscreen',
    joinName: guestName,
    localDeviceName: localIdentity?.deviceName,
    startHost: false,
    unsupportedTarget: t('remote.ext.unsupportedTarget'),
    onAdmitted: (_target, hostDeviceType) => onLaunchGuest?.(hostDeviceType),
  });
  // Unpaired guests are always known by address.
  const extending = session.admittedGuests.filter((g) => !!g.ip && g.mode === 'extendscreen');

  return (
    <div className="ig-stack">
      {/* Devices extending this computer */}
      {extending.map((guest) => (
        <GuestRow
          key={guest.ip}
          label={guest.name || guestName}
          statusText={t('tools.ext.extending')}
          icon={<ExtendIcon size={16} strokeWidth={2} />}
          onEnd={(block) => endGuestSafely(() => session.endGuest(guest, block, { blockName: guestName }))}
        />
      ))}

      {isMobile ? (
        /* Phone: connect to a computer, laid out like Remote Input */
        <GuestJoinForm
          session={session}
          hint={t('tools.ext.joinHint')}
          hintSize="13px"
          placeholder={t('tools.computerIpPlaceholder')}
        />
      ) : (
        /* Computer: host this screen, or connect to another computer */
        <div className="fx-split-container">
          <div className="fx-split">
            <GuestHostColumn
              qrDataUrl={qrDataUrl}
              ipAddress={localIdentity?.ipAddress}
              hint={t('tools.ext.hostHint')}
              alt={t('remote.ext.hostQrAlt')}
            />
            <div className="fx-split-divider" />
            <GuestConnectColumn
              session={session}
              title={t('tools.connect')}
              hint={t('tools.ext.joinHintShort')}
              placeholder={t('tools.computerIpShort')}
            />
          </div>
        </div>
      )}

      <GuestJoinDialogs session={session} waitingLabel={t('tools.connectingComputer')} />

      {!isMobile && session.pendingGuests.length > 0 && (
        <GuestPendingModal
          session={session}
          title={t('tools.ext.requestTitle')}
          iconType="input"
          subtitle={t('tools.ext.requestSubtitle')}
        />
      )}
    </div>
  );
};

export default ExtendScreenTab;
