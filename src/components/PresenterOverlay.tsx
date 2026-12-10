import React, { useRef, useEffect, useState } from 'react';
import { t } from '../i18n';
import { useLandscapeOrientation } from '../hooks/useLandscapeOrientation';
import { OverlayHeaderActions } from './RemoteIcons';
import { IS_ANDROID } from '../utils/platform';
import { useOverlayDialog } from './overlays/useOverlayDialog';
import { sendOrReport, sendQuietly } from './overlays/sendInput';
import { link } from '../bridge/link';
import './overlays/overlays.css';
import '../i18n/en/tools';

interface PresenterOverlayProps {
  deviceId: string;
  // A phone target gets a portrait surface; anything else (including unknown) is landscape.
  hostDeviceType?: string;
  onClose: () => void;
}

// Scales applied to the visual (post-rotation) axes of a touch delta.
const HORIZONTAL_TOUCH_SCALE = 3.0; // visual X
const VERTICAL_TOUCH_SCALE = 2.6;   // visual Y
const PHONE_VERTICAL_TOUCH_SCALE = 5.5; // visual Y when the target is a phone

// Special-key codes (key_for_code() in core/input_line.rs).
const KEY_PREV = 8;
const KEY_NEXT = 9;
const KEY_ESCAPE = 14;
const KEY_FULLSCREEN = 25;

// Keyboard: this overlay captures no keys of its own (slides move with its buttons, and on a TV the arrow
// keys belong to D-pad focus navigation). So Tab is trapped like in any dialog, and Escape or Android Back
// ends the presentation pointer and closes, exactly like the close button.
const PresenterOverlay: React.FC<PresenterOverlayProps> = ({ deviceId, hostDeviceType, onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const lastTouch = useRef<{ x: number; y: number } | null>(null);
  const holdTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const linkApi = link;
  const isLocalMobile = IS_ANDROID;
  // Starts in the layout that suits the target (landscape for a PC or TV, portrait for a phone); the
  // toggle in the header overrides it.
  const [viewMode, setViewMode] = useState<'portrait' | 'landscape' | null>(null);
  const forceLandscape = isLocalMobile && (viewMode ? viewMode === 'landscape' : hostDeviceType !== 'phone');
  const { className, transformDelta } = useLandscapeOrientation(forceLandscape);

  const stopHold = () => {
    if (holdTimer.current) clearInterval(holdTimer.current);
    holdTimer.current = null;
  };

  const stopAndClose = () => {
    stopHold();
    // Closing goes ahead even if the stop is lost: the host hides the dot on its own shortly after.
    sendQuietly(linkApi.sendPresenterStop(deviceId));
    onClose();
  };
  useOverlayDialog(dialogRef, stopAndClose);

  // Unmounting with a finger still down (the session ended under it) must not leave the keep-alive running.
  useEffect(() => stopHold, []);

  useEffect(() => {
    const unsub = linkApi.onInputGuestClosed(() => {
      stopHold();
      onClose();
    });
    // The host of a paired session ends it by kicking this device (link.input.kicked); there is
    // no socket of our own to watch close.
    const unsubKicked = linkApi.onInputKicked((srcId: string) => {
      if (srcId === deviceId) {
        stopHold();
        onClose();
      }
    });
    return () => {
      unsub?.();
      unsubKicked?.();
    };
  }, [deviceId, linkApi, onClose]);

  const handleTouchStart = (e: React.TouchEvent) => {
    e.preventDefault();
    const touch = e.touches[0];
    lastTouch.current = { x: touch.clientX, y: touch.clientY };
    stopHold();
    // While a finger is down, empty moves every 200ms keep the dot from auto-hiding.
    holdTimer.current = setInterval(() => {
      if (lastTouch.current && linkApi) sendQuietly(linkApi.sendPresenterMove(deviceId, 0, 0));
    }, 200);
    // Shows the dot at its last position as soon as the screen is touched.
    if (linkApi) sendQuietly(linkApi.sendPresenterMove(deviceId, 0, 0));
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    e.preventDefault();
    if (!lastTouch.current || !linkApi) return;
    const touch = e.touches[0];
    const rawDx = (touch.clientX - lastTouch.current.x) / window.innerWidth;
    const rawDy = (touch.clientY - lastTouch.current.y) / window.innerHeight;
    lastTouch.current = { x: touch.clientX, y: touch.clientY };

    // Only a rotated surface needs its touch axes converted.
    const { dx: visDx, dy: visDy } = forceLandscape ? transformDelta(rawDx, rawDy) : { dx: rawDx, dy: rawDy };
    const finalDx = visDx * HORIZONTAL_TOUCH_SCALE;
    // A tall phone host shrinks vertical deltas by its aspect ratio, so it needs a stronger vertical gain.
    const finalDy = visDy * (hostDeviceType === 'phone' ? PHONE_VERTICAL_TOUCH_SCALE : VERTICAL_TOUCH_SCALE);

    sendQuietly(linkApi.sendPresenterMove(deviceId, finalDx, finalDy));
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    e.preventDefault();
    lastTouch.current = null;
    stopHold();
  };

  // Portrait: three buttons on the first row and two on the second, each row filled edge to edge (a
  // six-column grid, spans of 2 then 3). Sideways they sit in a single row.
  const span = (n: 2 | 3) => (forceLandscape ? '' : ` ov-span-${n}`);

  const triggerSpecialKey = (key: number) => {
    if (linkApi) sendOrReport(linkApi.sendSpecialKey(deviceId, key));
  };

  return (
    <div
      ref={dialogRef}
      id="presenterSurface"
      className={forceLandscape ? `${className} ov-rotated` : 'ov-surface'}
      role="dialog"
      aria-modal="true"
      aria-label={t('tools.presenter.title')}
      tabIndex={-1}
    >
      <div className="ov-header">
        <h2 className="ov-title">{t('tools.presenter.title')}</h2>
        <OverlayHeaderActions
          showViewMode={isLocalMobile}
          landscape={forceLandscape}
          onToggleView={() => setViewMode(forceLandscape ? 'portrait' : 'landscape')}
          onClose={stopAndClose}
        />
      </div>

      <div
        id="presenterDragArea"
        className="ov-pres-drag"
        role="application"
        aria-roledescription={t('tools.input.surfaceRole')}
        aria-label={t('tools.pres.dragArea')}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {t('tools.pres.dragArea')}
        <span className="ov-pres-hint">{t('tools.pres.dragHint')}</span>
      </div>

      <div className={forceLandscape ? 'ov-pres-grid ov-pres-grid--row' : 'ov-pres-grid'}>
        <button type="button" className={`ov-btn${span(2)}`} onClick={() => sendOrReport(linkApi.cycleTargetDisplay(deviceId))} aria-label={t('tools.pres.nextScreen')}>
          {t('tools.pres.screen')} <span aria-hidden="true">⇆</span>
        </button>
        <button type="button" className={`ov-btn${span(2)}`} onClick={() => triggerSpecialKey(KEY_FULLSCREEN)}>{t('tools.pres.fullscreen')}</button>
        <button type="button" className={`ov-btn${span(2)}`} onClick={() => triggerSpecialKey(KEY_ESCAPE)}>{t('tools.pres.exit')}</button>
        <button type="button" className={`ov-btn ov-btn--strong${span(3)}`} onClick={() => triggerSpecialKey(KEY_PREV)}>
          <span aria-hidden="true">◀ </span>{t('tools.pres.prev')}
        </button>
        {/* Focus starts here, so Enter advances the slides and cannot land on Exit by accident. */}
        <button type="button" className={`ov-btn ov-btn--strong${span(3)}`} onClick={() => triggerSpecialKey(KEY_NEXT)} data-autofocus>
          {t('tools.pres.next')}<span aria-hidden="true"> ▶</span>
        </button>
      </div>
    </div>
  );
};

export default PresenterOverlay;
