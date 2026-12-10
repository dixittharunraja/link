import React, { useRef, useEffect, useState } from 'react';
import { t } from '../i18n';
import { useLandscapeOrientation } from '../hooks/useLandscapeOrientation';
import { PenIcon, MouseIcon, KeyboardIcon, UndoIcon, RedoIcon, LeftClickIcon, MiddleClickIcon, RightClickIcon, IconButton, OverlayHeaderActions, SoftKeyboardInput } from './RemoteIcons';
import { useSoftKeyboard } from '../hooks/useSoftKeyboard';
import { IS_ANDROID } from '../utils/platform';
import { useTouchpad } from '../hooks/useTouchpad';
import { rotatedPenMapper, useDigitizer } from './overlays/useDigitizer';
import { keepKeyForTarget, useOverlayDialog } from './overlays/useOverlayDialog';
import { sendOrReport, sendQuietly } from './overlays/sendInput';
import { link } from '../bridge/link';
import './overlays/overlays.css';
import '../i18n/en/tools';

interface RemoteInputOverlayProps {
  deviceId: string;
  // A phone target gets a portrait surface; anything else (including unknown) is landscape.
  hostDeviceType?: string;
  onClose: () => void;
}

// Scales touch deltas so the cursor can cross a full desktop display comfortably.
const MOUSE_SENSITIVITY = 2.2;

// Special-key codes (key_for_code() in core/input_line.rs). Ctrl shortcuts only come from a hardware keyboard
// attached to the phone.
const SHORTCUT_KEYS: Record<string, number> = { a: 40, c: 41, v: 42, x: 43 }; // Select all, Copy, Paste, Cut
const EDIT_KEYS: Record<string, number> = {
  Backspace: 1,
  Enter: 12,
  Escape: 14,
  ArrowLeft: 4,
  ArrowUp: 5,
  ArrowRight: 6,
  ArrowDown: 7,
};

// Keyboard: while the hidden typing field has focus, Escape is a key for the target (code 14) and stays
// there, so it does not close the overlay; anywhere else in the overlay Escape closes it, as does Android
// Back (a separate event, never forwarded). Tab is not forwarded, so the dialog's Tab trap applies as usual.
const RemoteInputOverlay: React.FC<RemoteInputOverlayProps> = ({ deviceId, hostDeviceType, onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const linkApi = link;
  const isMobile = IS_ANDROID;
  // Starts in the layout that suits the target (landscape for a PC or TV, portrait for a phone); the
  // toggle in the header overrides it.
  const [viewMode, setViewMode] = useState<'portrait' | 'landscape' | null>(null);
  const forceLandscape = isMobile && (viewMode ? viewMode === 'landscape' : hostDeviceType !== 'phone');
  const { className, transformDelta, orientation } = useLandscapeOrientation(forceLandscape);

  const { handleTouchStart, handleTouchMove, handleTouchEnd } = useTouchpad({ deviceId, transformDelta, sensitivity: MOUSE_SENSITIVITY });

  useOverlayDialog(dialogRef, onClose);

  useEffect(() => {
    const unsub = linkApi.onInputGuestClosed(() => {
      onClose();
    });
    // The host of a paired session ends it by kicking this device (link.input.kicked); there is
    // no socket of our own to watch close.
    const unsubKicked = linkApi.onInputKicked((srcId: string) => {
      if (srcId === deviceId) onClose();
    });
    return () => {
      unsub?.();
      unsubKicked?.();
    };
  }, [deviceId, linkApi, onClose]);

  // The digitizer (absolute stylus positioning) is a mode of this surface: it changes what the
  // center area and some buttons do, while the rest of the layout stays.
  const [mode, setMode] = useState<'mouse' | 'pen'>('mouse');

  const {
    canvasRef,
    sendPenAction,
    handlePenPointerDown,
    handlePenPointerMove,
    handlePenPointerUp,
  } = useDigitizer({
    deviceId,
    enabled: mode === 'pen',
    // Desktop, or a portrait surface: the surface and the target screen share an orientation.
    mapCoordinates: forceLandscape ? rotatedPenMapper(orientation === 'landscape-secondary') : undefined,
  });

  const { inputRef, isKeyboardActive, setIsKeyboardActive, toggleKeyboard: handleKeyboardToggle } = useSoftKeyboard();

  // A touch on the surface while the keyboard is up only closes the keyboard; that gesture is not
  // sent as mouse input.
  const dismissingKeyboard = useRef(false);
  const closeKeyboardOnTouch = (e: React.TouchEvent | React.PointerEvent): boolean => {
    if (isKeyboardActive) {
      inputRef.current?.blur();
      setIsKeyboardActive(false);
      dismissingKeyboard.current = true;
    }
    if (dismissingKeyboard.current) {
      e.preventDefault();
      const fingersLeft = 'touches' in e ? e.touches.length : 0;
      if (e.type === 'touchend' || e.type === 'touchcancel' || e.type === 'pointerup' || e.type === 'pointercancel') {
        if (fingersLeft === 0) dismissingKeyboard.current = false;
      }
      return true;
    }
    return false;
  };
  // Every surface gesture goes through closeKeyboardOnTouch first.
  const unlessDismissing = <E extends React.TouchEvent | React.PointerEvent>(handler: (e: E) => void) =>
    (e: E) => { if (!closeKeyboardOnTouch(e)) handler(e); };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (!val || !linkApi) return;
    // A negative special-key code carries a character (see key_for_code() in core/input_line.rs).
    for (let i = 0; i < val.length; i++) sendQuietly(linkApi.sendSpecialKey(deviceId, -val.charCodeAt(i)));
    e.target.value = '';
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const shortcut = (e.ctrlKey || e.metaKey) ? SHORTCUT_KEYS[e.key.toLowerCase()] : undefined;
    if (shortcut !== undefined) {
      // preventDefault keeps the shortcut from acting on the hidden local input; a local paste
      // would otherwise be sent as typed characters through handleInputChange.
      e.preventDefault();
      sendQuietly(linkApi.sendSpecialKey(deviceId, shortcut));
      return;
    }
    const code = EDIT_KEYS[e.key];
    if (code === undefined) return;
    if (e.key === 'Escape') keepKeyForTarget(e);
    sendQuietly(linkApi.sendSpecialKey(deviceId, code));
  };

  return (
    <div
      ref={dialogRef}
      id="touchpadSurface"
      className={forceLandscape ? `${className} ov-rotated` : 'ov-surface'}
      role="dialog"
      aria-modal="true"
      aria-label={t('tools.remoteInput.title')}
      tabIndex={-1}
    >
      <div className="ov-header ov-header--spaced">
        <h2 className="ov-title">{t('tools.remoteInput.title')}</h2>
        <OverlayHeaderActions showViewMode={isMobile} landscape={forceLandscape} onToggleView={() => setViewMode(forceLandscape ? 'portrait' : 'landscape')} onClose={onClose} />
        {/* Hidden input that receives the phone's soft keyboard */}
        <SoftKeyboardInput inputRef={inputRef} value="" onChange={handleInputChange} onKeyDown={handleKeyDown} onActiveChange={setIsKeyboardActive} />
      </div>
      <div
        ref={canvasRef}
        className="ov-input-surface"
        role="application"
        aria-roledescription={t('tools.input.surfaceRole')}
        aria-label={mode === 'pen' ? t('tools.input.penSurface') : t('tools.input.mouseSurface')}
        onTouchStart={mode === 'mouse' ? unlessDismissing(handleTouchStart) : undefined}
        onTouchMove={mode === 'mouse' ? unlessDismissing(handleTouchMove) : undefined}
        onTouchEnd={mode === 'mouse' ? unlessDismissing(handleTouchEnd) : undefined}
        onTouchCancel={mode === 'mouse' ? unlessDismissing(handleTouchEnd) : undefined}
        onPointerDown={mode === 'pen' ? unlessDismissing(handlePenPointerDown) : undefined}
        onPointerMove={mode === 'pen' ? unlessDismissing(handlePenPointerMove) : undefined}
        onPointerUp={mode === 'pen' ? unlessDismissing(handlePenPointerUp) : undefined}
        onPointerCancel={mode === 'pen' ? unlessDismissing(handlePenPointerUp) : undefined}
      >
        <span className="ov-help">{mode === 'pen' ? t('tools.input.penHelp') : t('tools.input.mouseHelp')}</span>
      </div>

      <div className="ov-toolbar5">
        {mode === 'mouse' ? (
          <IconButton title={t('tools.input.penMode')} onClick={() => setMode('pen')}><PenIcon /></IconButton>
        ) : (
          <IconButton title={t('tools.input.mouseMode')} onClick={() => setMode('mouse')}><MouseIcon /></IconButton>
        )}
        <IconButton title={t('tools.kbd.keyboard')} onClick={handleKeyboardToggle} active={isKeyboardActive} keepFocus><KeyboardIcon /></IconButton>
        {mode === 'mouse' ? (
          <>
            <IconButton title={t('tools.input.leftClick')} onClick={() => sendOrReport(linkApi.sendMouseClick(deviceId, 'left'))}><LeftClickIcon /></IconButton>
            <IconButton title={t('tools.input.middleClick')} onClick={() => sendOrReport(linkApi.sendMouseClick(deviceId, 'middle'))}><MiddleClickIcon /></IconButton>
            <IconButton title={t('tools.input.rightClick')} onClick={() => sendOrReport(linkApi.sendMouseClick(deviceId, 'right'))}><RightClickIcon /></IconButton>
          </>
        ) : (
          <>
            <IconButton title={t('tools.input.undo')} onClick={() => sendPenAction('undo')}><UndoIcon /></IconButton>
            <IconButton title={t('tools.input.redo')} onClick={() => sendPenAction('redo')}><RedoIcon /></IconButton>
            <button
              type="button"
              className="ov-btn ov-btn--bold"
              onClick={() => sendOrReport(linkApi.cycleTargetDisplay(deviceId))}
              aria-label={t('tools.input.nextScreen')}
            >
              {t('tools.pres.screen')} <span aria-hidden="true">⇆</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export default RemoteInputOverlay;
