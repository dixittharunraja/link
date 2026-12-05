import React from 'react';
import { t } from '../i18n';
import { SessionHostQr } from './SessionHostQr';
import { GuestControllerSlot, GuestJoinDialogs, GuestJoinForm, GuestPendingModal } from './InputGuestParts';
import { endGuestSafely } from './remoteView/endGuestSafely';
import { useHostQrCode } from '../utils/qr';
import { INPUT_GUEST_PORT } from '../utils/ports';
import { useInputGuestSession } from '../hooks/useInputGuestSession';
import { IS_TV } from '../utils/platform';
import { link as linkApi } from '../bridge/link';
import './tooltabs/toolTabs.css';
import '../i18n/en/tools';


interface RemoteInputTabProps {
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
  onLaunchTouchpad?: (targetId: string, hostDeviceType?: string) => void;
}

// A paired controller is only muted by a kick; release any held key and end its pen session.
const stopPaired = async (deviceId: string) => {
  await linkApi.sendSpecialKey(deviceId, 14); // Escape
  await linkApi.sendDigitizerSession(deviceId, 'end', 0, 0);
};

const RemoteInputTab: React.FC<RemoteInputTabProps> = ({
  localIdentity,
  isMobile,
  onLaunchTouchpad,
}) => {
  const qrDataUrl = useHostQrCode(true, localIdentity, INPUT_GUEST_PORT);
  // The PC's host runs on its own; a phone or TV starts it while this tool is open.
  const session = useInputGuestSession({
    mode: 'touchpad',
    joinName: t('tools.remoteInput.title'),
    localDeviceName: localIdentity?.deviceName,
    startHost: isMobile,
    unsupportedTarget: t('tools.input.unsupportedTarget'),
    onAdmitted: (target, hostDeviceType) => { if (target) onLaunchTouchpad?.(target, hostDeviceType); },
  });
  const admittedGuest = session.activeGuest;

  // Every device can be controlled; a PC and a TV only that, a phone can also control others.
  const canSend = isMobile && !IS_TV;

  return (
    <div className="tt-stack">
      {/* Pending Guest Approval Modal */}
      {session.pendingGuests.length > 0 && <GuestPendingModal session={session} />}

      {/* This device's QR code, and the phone controlling it (or, on a PC or TV, that it is waiting for one) */}
      <div className="tt-stack tt-stack--flush">
          <SessionHostQr
            qrDataUrl={qrDataUrl}
            ipAddress={localIdentity?.ipAddress}
            altText={t('tools.input.qrAlt')}
            subtitle={isMobile ? t('tools.input.qrSubtitlePhone') : t('tools.input.qrSubtitle')}
          />

          <div className="tt-divider" />

          {(admittedGuest || !canSend) && (
            <GuestControllerSlot
              guest={admittedGuest}
              statusText={t('tools.input.controlling')}
              waitingText={t('tools.input.waiting')}
              icon={(
                <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" /></svg>
              )}
              onEnd={(guest, block) => endGuestSafely(() => session.endGuest(guest, block, { stopPaired }))}
            />
          )}
      </div>

      {/* A phone also controls others: by address or by scanning their QR code */}
      {canSend && (
        <GuestJoinForm
          session={session}
          hint={t('tools.input.joinHint')}
          hintSize="13px"
          placeholder={t('tools.ipPlaceholder')}
        />
      )}

      <GuestJoinDialogs session={session} waitingLabel={t('tools.input.connecting')} />
    </div>
  );
};

export default RemoteInputTab;
