import React, { useEffect, useRef, useState } from 'react';
import { MapPin, RefreshCw, ExternalLink, Copy } from 'lucide-react';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { formatKmh, t, type MessageKey } from '../i18n';
import { errorMessage } from '../utils/errors';
import { ModalCloseButton } from './DialogCard';
import './dialogs/dialogs.css';
import {
  DeviceFix,
  LocateStatus,
  ago,
  embedMapUrl,
  formatAccuracy,
  lastLocation,
  mapsUrl,
  onLocation,
  requestLocation,
} from '../utils/deviceLocation';
import { link } from '../bridge/link';

interface LocateModalProps {
  deviceId: string;
  deviceName: string;
  /** Connected now: a fresh fix can be asked for. Offline shows the last known position only. */
  online: boolean;
  onClose: () => void;
}

// The located device stops looking after 30 s (LinkLocation.FRESH_TIMEOUT_MS); a little more for the trip back.
const SEARCH_TIMEOUT_MS = 35_000;

const STATUS_TEXT: Record<Exclude<LocateStatus, 'done'>, MessageKey> = {
  notAllowed: 'devices.locate.notAllowed',
  noPermission: 'devices.locate.noPermission',
  off: 'devices.locate.off',
  unavailable: 'devices.locate.unavailable',
};

function providerLabel(provider?: string): string {
  switch (provider) {
    case 'gps':
      return t('devices.locate.providerGps');
    case 'network':
      return t('devices.locate.providerNetwork');
    case 'fused':
      return t('devices.locate.providerFused');
    case 'ip':
      return t('devices.locate.providerIp');
    default:
      return provider || t('devices.locate.providerUnknown');
  }
}

// Locate: shows where a paired phone is, on a map with its accuracy, and keeps the newest fix as
// "last seen" (utils/deviceLocation.ts) for when the phone is lost and offline.
const LocateModal: React.FC<LocateModalProps> = ({ deviceId, deviceName, online, onClose }) => {
  useEscapeAndBack(onClose);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(dialogRef);
  const [fix, setFix] = useState<DeviceFix | null>(() => lastLocation(deviceId));
  const [status, setStatus] = useState<LocateStatus | null>(null);
  const [searching, setSearching] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  // Keeps "2 minutes ago" current while the dialog is open.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(
    () =>
      onLocation((id, next, nextStatus) => {
        if (id !== deviceId) return;
        if (next) setFix(lastLocation(deviceId) ?? next);
        if (nextStatus) {
          if (nextStatus !== 'done') setStatus(nextStatus);
          setSearching(false);
        }
      }),
    [deviceId],
  );

  useEffect(() => {
    if (!online) return;
    setStatus(null);
    setSearching(true);
    requestLocation(deviceId)?.catch?.(() => setSearching(false));
    const timer = setTimeout(() => setSearching(false), SEARCH_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [deviceId, online, attempt]);

  const open = (url: string) => {
    setOpenError(null);
    const api = link;
    if (!api.openExternal) {
      window.open(url, '_blank');
      return;
    }
    // The native side refuses any URL outside its allow-list; say so instead of failing silently.
    Promise.resolve()
      .then(() => api.openExternal(url))
      .catch((err: unknown) => setOpenError(t('devices.locate.openFailed', { reason: errorMessage(err) })));
  };

  const mapLink = fix ? mapsUrl(fix) : null;

  // "Copied" reverts after a moment; the timer goes with the dialog if it closes first.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    if (!fix) return;
    try {
      await navigator.clipboard.writeText(`${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)}`);
      setCopied(true);
    } catch {
      // Clipboard blocked: the coordinates are on screen to copy by hand.
    }
  };

  const stale = fix && !fix.fresh;

  return (
    <div className="modal" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="locate-modal-title"
        tabIndex={-1}
        className="modal-content dlg-sheet dlg-locate"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dlg-sheet-head dlg-locate-head">
          <h2 id="locate-modal-title" className="dlg-sheet-title dlg-locate-title">
            <MapPin size={18} className="dlg-noshrink" aria-hidden="true" />
            <span className="truncate" title={deviceName}>{t('devices.locate.title', { name: deviceName })}</span>
          </h2>
          <ModalCloseButton onClose={onClose} />
        </div>

        {fix ? (
          <>
            <div className="dlg-map">
              <iframe
                key={`${fix.latitude},${fix.longitude},${fix.accuracy}`}
                title={t('devices.locate.mapOf', { name: deviceName })}
                src={embedMapUrl(fix)}
                className="dlg-map-frame"
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            </div>
            <div className="dlg-locate-details">
              <div className="dlg-strong">
                {stale ? t('devices.locate.lastKnown') : t('devices.locate.current')} · {formatAccuracy(fix.accuracy)}
              </div>
              <div className="dlg-muted">
                {t('devices.locate.taken', { when: ago(fix.time), source: providerLabel(fix.provider) })}
                {fix.speed !== undefined && fix.speed > 1 ? ` · ${t('devices.locate.moving', { speed: formatKmh(fix.speed * 3.6) })}` : ''}
              </div>
              <div className="dlg-muted dlg-coords">
                {fix.latitude.toFixed(6)}, {fix.longitude.toFixed(6)}
              </div>
            </div>
          </>
        ) : (
          <div aria-live="polite" className="dlg-locate-empty">
            {online ? (searching ? t('devices.locate.asking') : t('devices.locate.noneReceived')) : t('devices.locate.noneKnown', { name: deviceName })}
          </div>
        )}

        {/* Search progress and the device's answer are announced as they change. */}
        <div aria-live="polite">
          {searching && fix && (
            <div className="dlg-note dlg-muted testing-pulse">
              {t('devices.locate.refining')}
            </div>
          )}
          {status && status !== 'done' && (
            <div className="dlg-note dlg-lh dlg-locate-status">
              {t(STATUS_TEXT[status])}
            </div>
          )}
        </div>
        {!online && (
          <div className="dlg-note dlg-lh dlg-muted">
            {t('devices.locate.offline', { name: deviceName })}
          </div>
        )}

        {openError && (
          <div role="alert" className="dlg-note dlg-lh dlg-error">
            {openError}
          </div>
        )}

        <div className="dlg-locate-actions">
          <button type="button" onClick={() => setAttempt((a) => a + 1)} disabled={!online || searching} className="dlg-icon-btn">
            <RefreshCw size={14} aria-hidden="true" /> {t('devices.locate.refresh')}
          </button>
          <button type="button" onClick={() => mapLink && open(mapLink)} disabled={!mapLink} className="dlg-icon-btn">
            <ExternalLink size={14} aria-hidden="true" /> {t('devices.locate.maps')}
          </button>
          <button type="button" onClick={copy} disabled={!fix} aria-live="polite" className="dlg-icon-btn">
            <Copy size={14} aria-hidden="true" /> {copied ? t('devices.locate.copied') : t('devices.locate.copy')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default LocateModal;
