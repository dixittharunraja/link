import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../utils/errors';
import { toast } from '../utils/toast';
import { formatBytes, t } from '../i18n';
import { IS_ANDROID } from '../utils/platform';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { ShareOffer } from '../types/link';
import type { SetModal } from './useModal';
import { link as linkApi } from '../bridge/link';



/**
 * A paired device offers files to this PC. The user is always asked: Accept (then pick a folder, every
 * time) or Reject. Offers queue up and are shown one at a time whenever no other dialog is open.
 */
export function useShareOffers(addLog: (msg: string) => void, activeModal: ModalDialogProps | null, setActiveModal: SetModal) {
  const [shareQueue, setShareQueue] = useState<ShareOffer[]>([]);
  const shownShareId = useRef<string | null>(null);

  useEffect(() => {
    if (IS_ANDROID) return;
    const unsubOffer = linkApi.onShareOffer((offer) =>
      setShareQueue((q) => (q.some((o) => o.transferId === offer.transferId) ? q : [...q, offer])),
    );
    const unsubClosed = linkApi.onShareOfferClosed((transferId) => {
      setShareQueue((q) => q.filter((o) => o.transferId !== transferId));
      if (shownShareId.current === transferId) {
        shownShareId.current = null;
        setActiveModal(null);
      }
    });
    const unsubStatus = linkApi.onShareStatus((status) => {
      if (status.state !== 'offered') addLog(status.message);
    });
    return () => {
      unsubOffer?.();
      unsubClosed?.();
      unsubStatus?.();
    };
  }, [addLog, setActiveModal]);

  // Shows the oldest waiting offer whenever no other dialog is open.
  useEffect(() => {
    if (IS_ANDROID || activeModal || shareQueue.length === 0) return;
    const offer = shareQueue[0];
    const done = () => {
      shownShareId.current = null;
      setShareQueue((q) => q.filter((o) => o.transferId !== offer.transferId));
      setActiveModal(null);
    };
    shownShareId.current = offer.transferId;
    const more = offer.count > offer.names.length ? ` ${t('common.andMore', { count: offer.count - offer.names.length })}` : '';
    setActiveModal({
      type: 'confirm',
      title: t('devices.share.title', { name: offer.deviceName, count: offer.count }),
      message: t('devices.share.message', { names: `${offer.names.join(', ')}${more}`, size: formatBytes(offer.totalSize) }),
      confirmLabel: t('common.guest.accept'),
      cancelLabel: t('common.guest.reject'),
      onCancel: () => {
        void linkApi.rejectShare(offer.transferId);
        done();
      },
      onConfirm: async () => {
        // The folder is asked for every time. Closing the picker leaves this prompt open.
        const dir = await linkApi.pickPortalSaveDir();
        if (!dir) return;
        try {
          await linkApi.acceptShare(offer.transferId, dir);
        } catch (err) {
          addLog(`Could not accept the files: ${errorMessage(err, 'unknown error')}`);
          toast.error(t('common.err.acceptFiles', { reason: errorMessage(err, 'unknown error') }));
        }
        done();
      },
    });
  }, [activeModal, shareQueue, addLog, setActiveModal]);
}
