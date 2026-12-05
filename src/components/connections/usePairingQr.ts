import { useEffect, useState } from 'react';
import { createLinkQrDataUrl, createPairingQrDataUrl } from '../../utils/qr';
import { LINK_PORT } from '../../utils/ports';
import { link } from '../../bridge/link';

// How often the one-time pairing token is renewed while the code is on screen (it expires shortly after).
const RENEW_MS = 30000;

/**
 * This device's pairing QR, drawn while `open`. New devices can pair only while the Add device screen is up:
 * the pairing window opens with it, the code carries this device's key fingerprint and a one-time token, and
 * the token is renewed before it expires. The window closes again when `open` turns off or on unmount.
 * `addressKey` changes when this device's addresses do (a new network), which draws the code again.
 */
export function usePairingQr(open: boolean, addressKey?: string): string | null {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setQrDataUrl(null);
      return;
    }
    const api = link;
    let cancelled = false;
    let addresses = '';
    let fingerprint = '';
    const draw = async (token: string) => {
      const url = await createPairingQrDataUrl(addresses, LINK_PORT, fingerprint, token);
      if (!cancelled) setQrDataUrl(url);
    };
    void (async () => {
      try {
        const id = await api.getIdentity();
        addresses = id.ipAddresses && id.ipAddresses.length > 0 ? id.ipAddresses.join(',') : id.ipAddress || '127.0.0.1';
        if (!api.openPairingWindow) {
          // A build without the pairing window: a plain address code, verified by comparing codes.
          const url = await createLinkQrDataUrl(addresses, LINK_PORT);
          if (!cancelled) setQrDataUrl(url);
          return;
        }
        const opened = await api.openPairingWindow();
        fingerprint = opened.fingerprint;
        await draw(opened.token);
      } catch (err) {
        console.error('Failed to generate QR Code:', err);
      }
    })();
    // A device just paired with the code on screen: its token is used up, so the code redraws with the new one
    // and the next device can scan straight away.
    const unsubRenewed = api.onPairingTokenRenewed((token) => {
      if (token && fingerprint) void draw(token).catch(() => {});
    });
    // Runs only while the Add device screen is open.
    const renew = setInterval(() => {
      api.refreshPairingToken()
        // Returned, so a code that fails to draw lands in the catch too; the current code stays up until it expires.
        .then((token) => (token && fingerprint ? draw(token) : undefined))
        .catch(() => {});
    }, RENEW_MS);
    return () => {
      cancelled = true;
      clearInterval(renew);
      unsubRenewed();
      // Closing is best effort: the window also times out on its own.
      Promise.resolve(api.closePairingWindow()).catch(() => {});
    };
  }, [open, addressKey]);

  return qrDataUrl;
}
