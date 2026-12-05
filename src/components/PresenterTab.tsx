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


interface PresenterTabProps {
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
  onLaunchPresenter?: (targetId: string, hostDeviceType?: string) => void;
}

// A paired presenter is only muted by a kick; stop its pointer and leave the slideshow.
const stopPaired = async (deviceId: string) => {
  await linkApi.sendPresenterStop(deviceId);
  await linkApi.sendSpecialKey(deviceId, 14); // Escape
};

const PresenterTab: React.FC<PresenterTabProps> = ({
  localIdentity,
  isMobile,
  onLaunchPresenter,
}) => {
  const qrDataUrl = useHostQrCode(true, localIdentity, INPUT_GUEST_PORT);
  const session = useInputGuestSession({
    mode: 'presenter',
    joinName: t('tools.presenter.title'),
    localDeviceName: localIdentity?.deviceName,
    startHost: isMobile,
    onAdmitted: (target, hostDeviceType) => { if (target) onLaunchPresenter?.(target, hostDeviceType); },
  });

  return (
    <div className="tt-stack">
      {/* QR Section - Top */}
      <SessionHostQr
        qrDataUrl={qrDataUrl}
        ipAddress={localIdentity?.ipAddress}
        altText={t('tools.pres.qrAlt')}
        subtitle={t('tools.pres.qrSubtitle')}
      />

      {session.hostError && (
        <div role="alert" className="tt-error tt-error--center">
          {t('tools.startFailed', { reason: session.hostError })}
        </div>
      )}

      <div className="tt-divider" />

      {/* A TV is only presented to: it hosts like a PC and has no form to connect out. */}
      {!isMobile || IS_TV ? (
        <GuestControllerSlot
          guest={session.activeGuest}
          statusText={t('tools.pres.controlling')}
          waitingText={t('tools.pres.waiting')}
          icon={(
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3" /></svg>
          )}
          onEnd={(guest, block) => endGuestSafely(() => session.endGuest(guest, block, { stopPaired }))}
        />
      ) : (
        <GuestJoinForm
          session={session}
          hint={t('tools.pres.joinHint')}
          hintSize="12px"
          placeholder={t('tools.computerIpPlaceholder')}
        />
      )}

      <GuestJoinDialogs session={session} waitingLabel={t('tools.pres.connecting')} />

      <GuestPendingModal
        session={session}
        title={t('tools.pres.requestTitle')}
        iconType="presenter"
        subtitle={t('tools.pres.requestSubtitle')}
      />
    </div>
  );
};

export default PresenterTab;
