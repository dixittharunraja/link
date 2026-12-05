import React from 'react';
import { t } from '../i18n';
import { ScannerModal, IpScanField, ConnectingCard, PendingGuestsModal, PrimaryButton, type PendingGuestsModalProps } from './ModalDialog';
import { AudioListenerRow } from './AudioListenerRow';
import { DialogCard } from './DialogCard';
import { HostQrImage } from './remoteView/HostQrImage';
import type { InputGuest, InputGuestSessionState } from '../hooks/useInputGuestSession';
import '../i18n/en/tools';
import '../i18n/en/remote';
import './remoteView/guest.css';

// The pieces the four input-guest tools (Presenter, Remote Input, Remote Control, Extend Screen) lay out
// in their own ways, all driven by useInputGuestSession.

type Session = InputGuestSessionState;

const JoinField: React.FC<{ session: Session; placeholder: string }> = ({ session, placeholder }) => (
  <IpScanField
    value={session.joinIpInput}
    onChange={session.setJoinIpInput}
    onScanClick={() => session.setShowScannerModal(true)}
    onEnter={() => session.connect()}
    placeholder={placeholder}
  />
);

const ConnectButton: React.FC<{ session: Session }> = ({ session }) => (
  <PrimaryButton onClick={() => session.connect()} disabled={!session.joinIpInput.trim()}>
    {t('tools.connect')}
  </PrimaryButton>
);

/** A phone's form for joining a host by address or by scanning its QR code. */
export const GuestJoinForm: React.FC<{ session: Session; hint: string; hintSize: '12px' | '13px'; placeholder: string }> = ({
  session, hint, hintSize, placeholder,
}) => (
  <div className="ig-form">
    <div className={hintSize === '13px' ? 'ig-hint ig-hint--13' : 'ig-hint'}>{hint}</div>
    <JoinField session={session} placeholder={placeholder} />
    {session.connectError && (
      <div role="alert" className="ig-error">
        {session.connectError}
      </div>
    )}
    <ConnectButton session={session} />
  </div>
);

/** The connect half of a computer's two-column host/connect layout. */
export const GuestConnectColumn: React.FC<{ session: Session; title: string; hint: string; placeholder: string }> = ({
  session, title, hint, placeholder,
}) => (
  <div className="fx-split-col ig-col ig-col--connect">
    <div className="ig-col-title">{title}</div>
    <div className="ig-hint">{hint}</div>
    {session.connectError && (
      <div role="alert" className="ig-error ig-error--wrap">{session.connectError}</div>
    )}
    <div className="ig-join-actions">
      <JoinField session={session} placeholder={placeholder} />
      <ConnectButton session={session} />
    </div>
  </div>
);

/** The host half of a computer's two-column layout: this device's QR code and address. */
export const GuestHostColumn: React.FC<{ qrDataUrl: string | null; ipAddress?: string; hint: string; alt: string }> = ({
  qrDataUrl, ipAddress, hint, alt,
}) => (
  <div className="fx-split-col ig-col ig-col--host">
    <div className="ig-col-title">{t('tools.rc.hostScreen')}</div>
    <div className="ig-hint">{hint}</div>
    <HostQrImage dataUrl={qrDataUrl} alt={alt} />
    <div className="ig-address">{ipAddress || t('remote.addressUnknown')}</div>
  </div>
);

/** The connecting/PIN card while joining, and the QR scanner that fills in the address. */
export const GuestJoinDialogs: React.FC<{ session: Session; waitingLabel: string }> = ({ session, waitingLabel }) => (
  <>
    {session.connecting && (
      <DialogCard onCancel={session.cancelConnect} zIndex={2000} ariaLabel={t('tools.connecting')}>
        <ConnectingCard
          targetLabel={session.activeHost || session.joinIpInput}
          phase={session.connectingPhase}
          pin={session.pin}
          onCancel={session.cancelConnect}
          waitingLabel={waitingLabel}
        />
      </DialogCard>
    )}

    <ScannerModal
      open={session.showScannerModal}
      onClose={() => session.setShowScannerModal(false)}
      onDecoded={(scannedIp) => {
        session.setJoinIpInput(scannedIp);
        session.setShowScannerModal(false);
        session.connect(scannedIp);
      }}
      title={t('tools.scanSessionQr')}
    />
  </>
);

/** Asks the host to approve the guests waiting with a PIN. */
export const GuestPendingModal: React.FC<{ session: Session } & Pick<PendingGuestsModalProps, 'title' | 'iconType' | 'subtitle'>> = ({
  session, ...labels
}) => (
  <PendingGuestsModal
    guests={session.pendingGuests.map((g) => ({ connId: g.connId, pin: g.pin, remoteAddress: g.ip, deviceName: g.name }))}
    {...labels}
    onAccept={session.acceptPending}
    onReject={session.rejectPending}
    onBlock={session.blockPending}
  />
);

/** A guest using this device, with buttons to end or block it. */
export const GuestRow: React.FC<{ label: string; statusText: string; icon: React.ReactNode; onEnd: (block: boolean) => void }> = ({
  label, statusText, icon, onEnd,
}) => (
  <AudioListenerRow
    label={label}
    statusText={statusText}
    icon={icon}
    onKick={() => onEnd(false)}
    onBlock={() => onEnd(true)}
  />
);

/** The guest controlling this device, or that it is still waiting for one. */
export const GuestControllerSlot: React.FC<{
  guest: InputGuest | null;
  statusText: string;
  waitingText: string;
  icon: React.ReactNode;
  onEnd: (guest: InputGuest, block: boolean) => void;
}> = ({ guest, statusText, waitingText, icon, onEnd }) => (
  <div className="ig-slot">
    {guest ? (
      <GuestRow label={guest.name} statusText={statusText} icon={icon} onEnd={(block) => onEnd(guest, block)} />
    ) : (
      <div role="status" className="ig-waiting">
        {waitingText}
      </div>
    )}
  </div>
);
