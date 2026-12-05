import { useEffect } from 'react';
import { errorMessage } from '../utils/errors';
import { IS_ANDROID } from '../utils/platform';
import type { SetModal, ShowInfo } from './useModal';
import { t } from '../i18n';
import { link as linkApi } from '../bridge/link';


/**
 * Sharing this PC's screen (on a PC without a hardware encoder) and using a phone as the webcam need Cisco's free
 * H.264 component. It is not bundled (that is what keeps its patent cover valid), so the first time it is needed
 * the user is asked once and it is downloaded from Cisco.
 */
export function useH264Prompt(addLog: (msg: string) => void, setActiveModal: SetModal, showInfo: ShowInfo) {
  useEffect(() => {
    if (IS_ANDROID) return;
    return linkApi.onH264ComponentNeeded((feature) => {
      const purpose = feature === 'camera' ? t('devices.h264.purposeCamera') : t('devices.h264.purposeScreen');
      setActiveModal({
        type: 'confirm',
        title: t('devices.h264.title'),
        message: t('devices.h264.message', { purpose }),
        confirmLabel: t('devices.h264.download'),
        cancelLabel: t('devices.h264.notNow'),
        onCancel: () => setActiveModal(null),
        onConfirm: async () => {
          setActiveModal(null);
          addLog(t('devices.h264.downloading'));
          try {
            await linkApi.h264Install();
            addLog(t('devices.h264.installed'));
            showInfo(t('devices.h264.installedTitle'), t('devices.h264.installedBody'));
          } catch (err) {
            const reason = errorMessage(err, t('devices.h264.failedReason'));
            addLog(t('devices.h264.failedLog', { reason }));
            showInfo(t('devices.h264.failedTitle'), reason);
          }
        },
      });
    });
  }, [addLog, setActiveModal, showInfo]);
}
