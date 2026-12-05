import { useEffect, useState } from 'react';
import { createLinkQrDataUrl, useHostQrCode } from '../../utils/qr';
import { toast } from '../../utils/toast';
import { t } from '../../i18n';
import { portalUrl, type LocalAddresses } from './portalAddresses';
import '../../i18n/en/files';

/**
 * The receiver's QR code. Another Link device scans a code that carries this device's key fingerprint and a
 * one-time token, so it can verify the host itself and there is no PIN to compare. A browser cannot do that, so
 * web mode shows a plain address code.
 */
export function usePortalQr(receiving: boolean, webMode: boolean, identity: LocalAddresses, port: number, primaryIp: string): string | null {
  const verifiedQrDataUrl = useHostQrCode(receiving && !webMode, identity, port);
  const [webQrDataUrl, setWebQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!receiving || !webMode) {
      setWebQrDataUrl(null);
      return;
    }
    let active = true;
    createLinkQrDataUrl(portalUrl(primaryIp, port))
      .then((url) => { if (active) setWebQrDataUrl(url); })
      .catch((err: unknown) => {
        console.error('Failed to generate portal QR:', err);
        toast.error(t('files.transfer.qrFailed'));
      });
    return () => { active = false; };
  }, [receiving, primaryIp, webMode, port]);

  return webMode ? webQrDataUrl : verifiedQrDataUrl;
}
