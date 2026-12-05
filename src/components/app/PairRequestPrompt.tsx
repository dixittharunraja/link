import React, { useRef } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { PendingGuestCard } from '../ModalDialog';
import type { PairRequest } from '../../hooks/usePairing';
import { t, type MessageKey } from '../../i18n';
import { reportFailure } from '../../utils/reportFailure';
import { toast } from '../../utils/toast';
import { link as linkApi } from '../../bridge/link';
import './app.css';

const TYPE_LABEL: Record<string, MessageKey> = {
  phone: 'nav.pairRequest.typePhone',
  tv: 'nav.pairRequest.typeTv',
  desktop: 'nav.pairRequest.typePc',
};

/**
 * An incoming pair request: accept, reject, or block the device. The prompt closes at once; a refusal from the
 * native side (the device left, say) is reported afterwards.
 *
 * By code: the code on both screens is the whole check, so the buttons ask whether they match, and "they don't
 * match" says what that may mean. By QR: the scanner already checked this device; what is left is whether the
 * scanning device is yours, so its name and type come first.
 */
const PairRequestPrompt: React.FC<{ request: PairRequest; onDone: () => void }> = ({ request, onDone }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  // It can arrive over another dialog (Add device is usually open while pairing): it takes focus and keeps
  // Tab inside, so a keyboard or TV remote reaches its buttons, and gives focus back when answered.
  useDialogFocus(cardRef);
  const name = request.deviceName || t('devices.pair.aDevice');
  const byQr = !!request.viaQr;
  const type = t(TYPE_LABEL[request.deviceType ?? ''] ?? 'nav.pairRequest.typeUnknown');
  const reject = (block: boolean) =>
    reportFailure(
      block ? linkApi.rejectPairing(request.deviceId, true, request.deviceName, request.deviceType) : linkApi.rejectPairing(request.deviceId, false),
      'nav.pairRequest.rejectFailed',
    );
  return (
    <div className="popup-overlay app-pair-overlay">
      <div ref={cardRef} className="card app-pair-card" role="alertdialog" aria-modal="true" aria-label={t('nav.pairRequest.title')} tabIndex={-1}>
        <PendingGuestCard
          title={t('nav.pairRequest.title')}
          iconType="trust"
          acceptLabel={byQr ? t('nav.pairRequest.pair') : t('nav.pairRequest.codesMatch')}
          rejectLabel={byQr ? undefined : t('nav.pairRequest.codesDiffer')}
          pinLabel={t('nav.pairRequest.compareHint', { name })}
          note={t('nav.pairRequest.scanned', { name, type })}
          guest={{
            connId: request.deviceId,
            pin: byQr ? '' : (request.verificationKey || '------'),
            remoteAddress: request.deviceId.slice(0, 8),
            deviceName: request.deviceName,
          }}
          subtitle={t('nav.pairRequest.subtitle')}
          onAccept={() => {
            reportFailure(linkApi.acceptPairing(request.deviceId), 'nav.pairRequest.acceptFailed');
            onDone();
          }}
          onReject={() => {
            reject(false);
            if (!byQr) toast.error(t('nav.pairRequest.mismatchWarning'));
            onDone();
          }}
          onBlock={() => {
            reject(true);
            onDone();
          }}
        />
      </div>
    </div>
  );
};

export default PairRequestPrompt;
