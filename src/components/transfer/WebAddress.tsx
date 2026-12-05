import React, { useEffect, useRef, useState } from 'react';
import { toast } from '../../utils/toast';
import { t } from '../../i18n';
import { errorText } from '../files/fileTypes';
import { portalUrl } from './portalAddresses';
import '../../i18n/en/files';
import './transfer.css';

/** How long the Copy button reads "Copied" after a copy. */
const COPIED_MS = 2000;

/**
 * Copies text to the clipboard. `copied` turns true only once the copy has worked, and back after a moment; a
 * failed copy (no clipboard permission, say) says so instead.
 */
function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (err) {
      toast.error(t('files.transfer.copyFailed', { reason: errorText(err) }));
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return { copied, copy };
}

/** The web portal's address with a Copy button, and the other networks' addresses (each copies on a click). */
const WebAddress: React.FC<{ addresses: string[]; port: number }> = ({ addresses, port }) => {
  const { copied, copy } = useCopy();
  const primary = portalUrl(addresses[0], port);
  return (
    <div className="ftx-web-address">
      <div className="ftx-address-pill">
        <span className="ftx-url">{primary}</span>
        <button
          type="button"
          onClick={() => copy(primary)}
          aria-label={copied ? t('files.transfer.copied') : t('files.transfer.copyAddress')}
          className={copied ? 'ftx-copy-btn ftx-copied' : 'ftx-copy-btn'}
        >
          <span aria-live="polite">{copied ? t('files.transfer.copied') : t('files.transfer.copy')}</span>
        </button>
      </div>
      {addresses.length > 1 && (
        <div className="ftx-other-networks">
          {t('files.transfer.otherNetworks')}{' '}
          {addresses.slice(1).map((ip, i) => {
            const url = portalUrl(ip, port);
            return (
              <span key={ip}>
                {i > 0 && ', '}
                <button
                  type="button"
                  className="btn-reset ftx-alt-address"
                  onClick={() => copy(url)}
                  title={t('files.transfer.clickToCopy')}
                  aria-label={t('files.transfer.copyNamed', { address: url })}
                >
                  {url}
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default WebAddress;
