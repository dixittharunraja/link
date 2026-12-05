import React, { useRef, useState } from 'react';
import { t } from '../i18n';
import { PenIcon, MouseIcon, KeyboardIcon, UndoIcon, RedoIcon, OverlayHeaderActions, SoftKeyboardInput, IconButton, LeftClickIcon, MiddleClickIcon, RightClickIcon } from './RemoteIcons';
import { DialogCard } from './DialogCard';
import { useLandscapeOrientation } from '../hooks/useLandscapeOrientation';
import { useTouchpad } from '../hooks/useTouchpad';
import { useSoftKeyboard } from '../hooks/useSoftKeyboard';
import { useDeviceApps } from '../hooks/useDeviceApps';
import { IS_ANDROID } from '../utils/platform';
import type { VolumeSink } from '../types/peer';
import { rotatedPenMapper, useDigitizer } from './overlays/useDigitizer';
import { useOverlayDialog } from './overlays/useOverlayDialog';
import { useTvRemoteKeys } from './overlays/useTvRemoteKeys';
import { sendOrReport } from './overlays/sendInput';
import { BackIcon, HomeIcon } from './overlays/KeyboardIcons';
import { ActionKeys, DpadPad, NAV_KEY_STYLE, NumberPad, SystemKeys, VolumeControl, type PadSize } from './overlays/TvRemotePads';
import { AppsPanel, FavouriteApps } from './overlays/TvRemoteApps';
import { link as linkApi } from '../bridge/link';
import './overlays/overlays.css';
import '../i18n/en/tools';

interface RemoteKeyboardOverlayProps {
  deviceId: string;
  deviceName: string;
  /** What is being controlled: a TV gets a D-pad; a phone is touch-driven and gets the touchpad. */
  deviceType?: string;
  /** The target's media volume, when it shares it (systemvolume): shown as a slider on the D-pad screen. */
  mediaVolume?: VolumeSink;
  onSetVolume?: (sinkName: string, volume: number) => void;
  onClose: () => void;
}

type SurfaceMode = 'keyboard' | 'touchpad' | 'pen' | 'apps';


// Remote Input for a TV target: keyboard, D-pad and pen (see the 'remoteinput' entry in
// DeviceControlPanel.tsx).
//
// Keyboard: while the hidden typing field has focus, Escape (sent as BACK) and Tab (TAB) are the TV's keys
// and stay with it (useTvRemoteKeys), so they neither close this overlay nor move focus out of the field.
// With focus on any button, Escape and Android Back close the overlay and Tab cycles inside it. The
// desktop dialog gets that from DialogCard, the phone's full-screen surface from useOverlayDialog.
const RemoteKeyboardOverlay: React.FC<RemoteKeyboardOverlayProps> = ({
  deviceId,
  deviceType,
  mediaVolume,
  onSetVolume,
  onClose,
}) => {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const { inputRef, isKeyboardActive, setIsKeyboardActive, toggleKeyboard: handleKeyboardToggle } = useSoftKeyboard();
  const { typedText, sendKey, sendText, handleKeyDown, handleInputChange } = useTvRemoteKeys(deviceId);
  // On the phone this is a full-screen surface like the other remote-input screens; on the desktop it
  // stays a dialog. Portrait by default; the toggle in the header lays it out sideways.
  const isMobile = IS_ANDROID;
  useOverlayDialog(surfaceRef, onClose, isMobile);

  // The surface below the header: the D-pad (the default), a touchpad (relative cursor) with a Pen switch
  // for absolute digitizer input (the cursor jumps to the touched spot), or the target's apps.
  // A phone is driven by touch, so it has no D-pad: it opens on the touchpad (or on pen from a PC, which has
  // no touchpad), and the keys it still needs (Back, Home, volume, play) sit in the toolbar.
  const phoneTarget = deviceType === 'phone';
  const [mode, setMode] = useState<SurfaceMode>(phoneTarget ? (isMobile ? 'touchpad' : 'pen') : 'keyboard');
  // The D-pad screen can swap its arrows for a number pad: channel numbers, PINs and codes on the TV.
  const [numpad, setNumpad] = useState(false);

  // One-tap app buttons for the target (a TV): every app it can launch, plus a few pinned favourites that
  // stay on this screen in every mode. Android only for now.
  const appsAvailable = isMobile && linkApi.supports('deviceApps');
  const { apps, pinned, loading: appsLoading, refresh: refreshApps, isPinned, togglePin, launch: launchApp } = useDeviceApps(deviceId, appsAvailable);

  const [viewMode, setViewMode] = useState<'portrait' | 'landscape'>('portrait');
  const forceLandscape = isMobile && viewMode === 'landscape';
  const { className, orientation, transformDelta } = useLandscapeOrientation(forceLandscape);

  // The surface is rotated in landscape, so a pen position has to be mapped back to the target screen.
  const { canvasRef, sendPenAction, handlePenPointerDown, handlePenPointerMove, handlePenPointerUp } = useDigitizer({
    deviceId,
    enabled: mode === 'pen',
    mapCoordinates: forceLandscape ? rotatedPenMapper(orientation === 'landscape-secondary') : undefined,
  });

  // Relative cursor on the TV: drag to move, tap to click, with the Left/Middle/Right buttons below.
  const { handleTouchStart, handleTouchMove, handleTouchEnd } = useTouchpad({
    deviceId,
    transformDelta,
    // Higher than the PC touchpad's 2.2: a TV is read from further away and the cursor has to cross a big
    // screen. The TV also speeds up fast strokes (LinkPointer).
    sensitivity: 5,
    enabled: mode === 'touchpad',
  });

  const padSize: PadSize = forceLandscape ? 'sideways' : isMobile ? 'phone' : 'desktop';

  // Toolbars on a phone: seven buttons, sideways in one row; in portrait a twelve-column grid so that the
  // first row of four and the second of three each fill the width (spans of 3, then 4). The desktop dialog
  // wraps its six buttons in one row.
  const toolbarClass = `ov-toolbar ${!isMobile ? 'ov-toolbar--6' : forceLandscape ? 'ov-toolbar--7' : 'ov-toolbar--12'}`;
  // IconButton takes only a style, so a portrait cell's span is passed that way.
  const cell = (n: 3 | 4): React.CSSProperties | undefined => (isMobile && !forceLandscape ? { gridColumn: `span ${n}` } : undefined);

  const keyboardButton = (style?: React.CSSProperties) => (
    <IconButton title={t('tools.kbd.keyboard')} onClick={handleKeyboardToggle} active={isKeyboardActive} keepFocus style={style}><KeyboardIcon /></IconButton>
  );
  const favouriteApps = appsAvailable ? <FavouriteApps pinned={pinned} onLaunch={launchApp} /> : null;
  const backHome = (
    <>
      <IconButton title={t('common.back')} onClick={() => sendKey('BACK')} style={cell(4)}><BackIcon /></IconButton>
      <IconButton title={t('tools.rcv.home')} onClick={() => sendKey('HOME')} style={cell(4)}><HomeIcon /></IconButton>
    </>
  );

  const modeTabs: [SurfaceMode, string][] = [];
  if (!phoneTarget) modeTabs.push(['keyboard', t('tools.kbd.dpad')]);
  if (isMobile) {
    modeTabs.push(['touchpad', t('tools.kbd.touchpad')]);
    if (appsAvailable) modeTabs.push(['apps', t('tools.kbd.apps')]);
  } else {
    modeTabs.push(['pen', t('tools.kbd.pen')]);
  }

  const pad = numpad ? <NumberPad size={padSize} onKey={sendKey} onText={sendText} /> : <DpadPad size={padSize} onKey={sendKey} />;
  const systemKeys = <SystemKeys onKey={sendKey} />;
  const actionKeys = (
    <ActionKeys keyboardButton={keyboardButton(NAV_KEY_STYLE)} numpad={numpad} onToggleNumpad={() => setNumpad((n) => !n)} onKey={sendKey} />
  );
  const volumeControl = <VolumeControl mediaVolume={mediaVolume} onSetVolume={onSetVolume} onKey={sendKey} />;

  const content = (
    <>
      <div className="ov-kbd-header">
        <h2 className="ov-kbd-title">{t('tools.remoteInput.title')}</h2>
        <OverlayHeaderActions showViewMode={isMobile} landscape={forceLandscape} onToggleView={() => setViewMode(forceLandscape ? 'portrait' : 'landscape')} onClose={onClose} />
      </div>

      {/* Surface: D-pad (the default), touchpad (relative cursor, with a Pen switch for absolute positioning), apps */}
      <div role="group" aria-label={t('tools.kbd.surface')} className="ov-tabs">
        {modeTabs.map(([id, label]) => {
          // Pen is a switch inside the touchpad on a phone, so the Touchpad tab stays lit in both.
          const active = id === 'touchpad' ? mode === 'touchpad' || mode === 'pen' : mode === id;
          return (
            <button
              key={id}
              type="button"
              className={active ? 'ov-tab ov-tab--active' : 'ov-tab'}
              onClick={() => setMode(id)}
              aria-pressed={active}
              title={id === 'pen' ? t('tools.kbd.penHint') : label}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Receives the soft keyboard's text. Invisible: the Keyboard button opens it. */}
      <SoftKeyboardInput inputRef={inputRef} value={typedText} onChange={handleInputChange} onKeyDown={handleKeyDown} onActiveChange={setIsKeyboardActive} />

      {mode === 'apps' && (
        <AppsPanel
          apps={apps}
          loading={appsLoading}
          onRefresh={refreshApps}
          isPinned={isPinned}
          onTogglePin={togglePin}
          onLaunch={launchApp}
        />
      )}

      {/* Touchpad: a relative cursor on the TV, like the PC's Remote Input */}
      {mode === 'touchpad' && (
        <div className="ov-panel ov-panel--fill">
          {phoneTarget && favouriteApps}
          <div
            className="ov-pad-area"
            role="application"
            aria-roledescription={t('tools.input.surfaceRole')}
            aria-label={t('tools.input.mouseSurface')}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
          >
            <span className="ov-help">{t('tools.kbd.touchpadHelp')}</span>
          </div>
          {/* Two rows in portrait (clicks and pen, then keyboard, back and home); one row sideways */}
          <div className={toolbarClass}>
            {keyboardButton(cell(3))}
            <IconButton title={t('tools.input.leftClick')} onClick={() => sendOrReport(linkApi.sendMouseClick(deviceId, 'left'))} style={cell(3)}><LeftClickIcon /></IconButton>
            <IconButton title={t('tools.input.middleClickTv')} onClick={() => sendOrReport(linkApi.sendMouseClick(deviceId, 'middle'))} style={cell(3)}><MiddleClickIcon /></IconButton>
            <IconButton title={t('tools.input.rightClickTv')} onClick={() => sendOrReport(linkApi.sendMouseClick(deviceId, 'right'))} style={cell(3)}><RightClickIcon /></IconButton>
            <IconButton title={t('tools.kbd.penHint')} onClick={() => setMode('pen')} style={cell(4)}><PenIcon /></IconButton>
            {backHome}
          </div>
        </div>
      )}

      {/* Pen: absolute positioning on the target's screen. A switch back to the touchpad on a phone. */}
      {mode === 'pen' && (
        <div className={isMobile ? 'ov-panel ov-panel--fill' : 'ov-panel'}>
          <div className="ov-pen-help">{t('tools.kbd.penHelp')}</div>
          <div
            ref={canvasRef}
            className={isMobile ? 'ov-pen-canvas ov-pen-canvas--fill' : 'ov-pen-canvas'}
            role="application"
            aria-roledescription={t('tools.input.surfaceRole')}
            aria-label={t('tools.input.penSurface')}
            onPointerDown={handlePenPointerDown}
            onPointerMove={handlePenPointerMove}
            onPointerUp={handlePenPointerUp}
            onPointerCancel={handlePenPointerUp}
          />
          <div className={toolbarClass}>
            {keyboardButton(cell(3))}
            {isMobile && <IconButton title={t('tools.kbd.mouseMode')} onClick={() => setMode('touchpad')} style={cell(3)}><MouseIcon /></IconButton>}
            <IconButton title={t('tools.input.undo')} onClick={() => sendPenAction('undo')} style={cell(3)}><UndoIcon /></IconButton>
            <IconButton title={t('tools.input.redo')} onClick={() => sendPenAction('redo')} style={cell(3)}><RedoIcon /></IconButton>
            <button
              type="button"
              className={`ov-action${isMobile && !forceLandscape ? ' ov-span-4' : ''}`}
              onClick={() => sendOrReport(linkApi.cycleTargetDisplay(deviceId))}
              aria-label={t('tools.input.nextScreen')}
            >
              {t('tools.pres.screen')} <span aria-hidden="true">⇆</span>
            </button>
            {backHome}
          </div>
        </div>
      )}

      {mode === 'keyboard' &&
        (forceLandscape ? (
          // Sideways there is little height: the pad on the left, favourites and the keys beside it.
          <div className="ov-kbd-row">
            {pad}
            <div className="ov-kbd-side">
              {favouriteApps}
              {systemKeys}
              {actionKeys}
              {volumeControl}
            </div>
          </div>
        ) : (
          <div className={isMobile ? 'ov-kbd-col ov-kbd-col--fill' : 'ov-kbd-col'}>
            {favouriteApps}
            {systemKeys}
            {pad}
            {actionKeys}
            {volumeControl}
          </div>
        ))}
    </>
  );

  // Mobile: the full-screen surface (rotated in landscape). Desktop: the dialog.
  return isMobile ? (
    <div
      ref={surfaceRef}
      id="remoteKeyboardSurface"
      className={forceLandscape ? `${className} ov-rotated` : 'ov-surface ov-surface--top'}
      role="dialog"
      aria-modal="true"
      aria-label={t('tools.remoteInput.title')}
      tabIndex={-1}
    >
      {content}
    </div>
  ) : (
    <DialogCard onCancel={onClose} maxWidth="460px" zIndex={10000} ariaLabel={t('tools.kbd.keyboard')}>
      {content}
    </DialogCard>
  );
};

export default RemoteKeyboardOverlay;
