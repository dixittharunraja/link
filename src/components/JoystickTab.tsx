import { useClaimGuestRequests } from '../hooks/useGuestRequests';
import React, { useState } from 'react';
import { t } from '../i18n';
import JoystickOverlay from './JoystickOverlay';
import { useJoystickSettings } from '../hooks/useJoystickSettings';
import { ScannerModal, IpScanField, ConnectingCard, PendingGuestsModal, PrimaryButton } from './ModalDialog';
import { DialogCard } from './DialogCard';
import { DriverAlert } from './joystick/DriverAlert';
import { HostPanel } from './joystick/HostPanel';
import { useJoystickHost } from './joystick/useJoystickHost';
import { useJoystickConnection } from './joystick/useJoystickConnection';
import { useHostQrCode } from '../utils/qr';
import { JOYSTICK_PORT } from '../utils/ports';
import { link } from '../bridge/link';
import './joystick/joystick.css';
import '../i18n/en/tools';

interface JoystickTabProps {
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
}

/**
 * The joystick tool. A computer hosts up to four virtual controllers (and needs the driver); a phone
 * joins a host by IP or QR code and then becomes the gamepad (JoystickOverlay).
 */
const JoystickTab: React.FC<JoystickTabProps> = ({ localIdentity, isMobile }) => {
  useClaimGuestRequests('joystick');
  const hosts = link.supports('joystickHost');
  const host = useJoystickHost(hosts);
  const qrDataUrl = useHostQrCode(true, localIdentity, JOYSTICK_PORT);
  const session = useJoystickConnection(localIdentity?.deviceName);
  const [joinIpInput, setJoinIpInput] = useState('');
  const [showScannerModal, setShowScannerModal] = useState(false);
  // Saved controller settings, shared with the controller App.tsx launches from the device panel.
  const joystickSettings = useJoystickSettings();

  if (session.activeHost && !session.connecting) {
    return (
      <JoystickOverlay
        {...joystickSettings}
        host={session.activeHost}
        onClose={session.disconnect}
        onDisconnected={session.onDisconnected}
      />
    );
  }

  const handleDecodedHost = (decoded: string) => {
    setShowScannerModal(false);
    setJoinIpInput(decoded);
    session.connect(decoded);
  };

  return (
    <div className="jo-tab">
      {hosts && (host.driverStatus === 'missing' || host.driverStatus === 'error') && (
        <DriverAlert checking={host.checkingDriver} onVerify={() => void host.verifyDriver()} />
      )}

      {hosts && (
        <HostPanel
          qrDataUrl={qrDataUrl}
          ipAddress={localIdentity?.ipAddress}
          controllers={host.controllers}
          onKick={host.kick}
          onBlock={host.block}
        />
      )}

      {isMobile && (
        <div className="jo-join">
          <div className="jo-join-hint">{t('tools.joy.joinHint')}</div>
          <IpScanField
            value={joinIpInput}
            onChange={setJoinIpInput}
            onScanClick={() => setShowScannerModal(true)}
            onEnter={() => session.connect(joinIpInput)}
            placeholder={t('tools.computerIpPlaceholder')}
          />
          {session.error && <div role="alert" className="jo-error">{session.error}</div>}
          <PrimaryButton onClick={() => session.connect(joinIpInput)} disabled={!joinIpInput.trim()}>
            {t('tools.joy.connect')}
          </PrimaryButton>
        </div>
      )}

      {session.connecting && (
        <DialogCard onCancel={session.disconnect} zIndex={2000} ariaLabel={t('tools.connecting')}>
          <ConnectingCard
            targetLabel={session.activeHost || joinIpInput}
            phase={session.phase}
            pin={session.pin}
            onCancel={session.disconnect}
            waitingLabel={t('tools.joy.connecting')}
          />
        </DialogCard>
      )}

      <ScannerModal
        open={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onDecoded={handleDecodedHost}
        title={t('tools.scanSessionQr')}
      />

      <PendingGuestsModal
        title={t('tools.joy.requestTitle')}
        iconType="joystick"
        guests={host.pendingGuests.map((g) => ({ connId: g.connId, pin: g.pin, remoteAddress: g.ip, deviceName: g.name }))}
        subtitle={t('tools.joy.requestSubtitle')}
        onAccept={(connId) => host.answerGuest(connId, 'accept')}
        onReject={(connId) => host.answerGuest(connId, 'reject')}
        onBlock={(connId) => host.answerGuest(connId, 'block')}
      />
    </div>
  );
};

export default JoystickTab;
