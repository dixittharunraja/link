import React, { useCallback, useEffect, useState } from 'react';
import { useLandscapeOrientation } from '../hooks/useLandscapeOrientation';
import { useSoftKeyboard } from '../hooks/useSoftKeyboard';
import { IS_ANDROID, IS_TV } from '../utils/platform';
import { SoftKeyboardInput } from './RemoteIcons';
import { SessionMenu } from './remoteView/SessionMenu';
import { ExitHint, ReconnectingNotice, SessionBubble, StreamPlaceholder } from './remoteView/ViewerParts';
import { useFramePointer } from './remoteView/useFramePointer';
import { usePhoneViewerChrome } from './remoteView/usePhoneViewerChrome';
import { useSessionBubble } from './remoteView/useSessionBubble';
import { useTitleBarInset } from './remoteView/useTitleBarInset';
import { useViewerStream } from './remoteView/useViewerStream';
import { useViewportSize } from './remoteView/useViewportSize';
import { useWindowFullscreen } from './remoteView/useWindowFullscreen';
import { link } from '../bridge/link';
import type { RemoteControlInput } from '../types/link';
import './remoteView/remoteView.css';

interface RemoteControlViewerProps {
  deviceId: string;
  deviceName: string;
  // Decides whether Android-only controls apply (a PC host has none) and seeds the orientation
  // until the first frame arrives (see frameIsLandscape).
  hostDeviceType?: string;
  // The host's connection state from App.tsx's peers map, so the viewer can resume after a drop.
  hostConnected?: boolean;
  onClose: () => void;
  onEndSession?: () => void;
  // Shows the PC's second screen (a real or virtual extra monitor) instead of its main screen, so
  // the phone works as an extended display.
  secondScreen?: boolean;
}

// Backspace and Enter, typed on a hardware or the on-screen keyboard: the host key to press, or null.
const editKey = (key: string) => (key === 'Backspace' ? 'BACKSPACE' : key === 'Enter' ? 'ENTER' : null);

// A host key for a key typed at the viewer itself, or a character to type, or nothing.
function inputForKey(e: React.KeyboardEvent): RemoteControlInput | null {
  const key = editKey(e.key) ?? (e.key === 'Escape' ? 'BACK' : null);
  if (key) return { action: 'key', key };
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) return { action: 'text', text: e.key };
  return null;
}

/** Shows another device's screen full screen and sends taps, scrolls and keys back to it. */
const RemoteControlViewer: React.FC<RemoteControlViewerProps> = ({
  deviceId,
  deviceName,
  hostDeviceType,
  hostConnected,
  onClose,
  onEndSession,
  secondScreen = false,
}) => {
  const isLocalMobile = IS_ANDROID;
  const isHostMobileLike = hostDeviceType === 'phone' || hostDeviceType === 'tv';
  const endSession = onEndSession ?? onClose;

  const { state, videoRef, sendInput, sendSignal } = useViewerStream({ deviceId, secondScreen, hostConnected, onEnded: endSession });
  const exitHint = usePhoneViewerChrome(isLocalMobile, endSession);
  const { isFullscreen, toggleFullscreen } = useWindowFullscreen();
  const viewport = useViewportSize();
  const titleBarInset = useTitleBarInset();
  const softKeyboard = useSoftKeyboard();
  const { setKeyboard } = softKeyboard;

  // The host says when one of its text fields gains or loses focus: the phone's keyboard follows.
  useEffect(() => {
    if (!isLocalMobile) return undefined;
    return link.onRemoteControlSignal((srcId, signal) => {
      if (srcId === deviceId && signal?.type === 'textFocus') setKeyboard(signal.focused === true);
    });
  }, [isLocalMobile, deviceId, setKeyboard]);

  // Which way the picture is laid out on the phone (mirroring and the second screen alike):
  // - The menu's switch (viewMode) decides once the user has used it.
  // - Until then the mirrored frame's own shape (its resolution) decides, so a landscape PC screen
  //   or a portrait monitor fills the phone. Before the first frame, the host's device type guesses.
  // Only the side of landscape (90 or 270) follows the phone's sensor.
  const [frameIsLandscape, setFrameIsLandscape] = useState<boolean | null>(null);
  const [viewMode, setViewMode] = useState<'portrait' | 'landscape' | null>(null);
  const frameWantsLandscape = frameIsLandscape ?? (hostDeviceType === 'desktop' || hostDeviceType === 'tv');
  // A TV is already landscape: rotating the page by 90 degrees (for a phone held sideways) would turn it over.
  const forceLandscape = isLocalMobile && !IS_TV && (viewMode ? viewMode === 'landscape' : frameWantsLandscape);
  const landscape = useLandscapeOrientation(forceLandscape);

  // The app's desktop title bar (z-index 50000) sits above this viewer, so anything pinned to the viewer's
  // top edge (the session bubble, the video's top rows) would hide behind it. Start the viewer below it,
  // except in true full screen where the viewer covers the whole screen.
  const topInset = isFullscreen || forceLandscape ? 0 : titleBarInset;
  const containerW = forceLandscape ? viewport.h : viewport.w;
  const containerH = (forceLandscape ? viewport.w : viewport.h) - topInset;

  const toLocalDelta = useCallback(
    (dx: number, dy: number) => (forceLandscape ? landscape.transformDelta(dx, dy) : { dx, dy }),
    [forceLandscape, landscape],
  );
  const bubble = useSessionBubble({ containerW, containerH, toLocalDelta });

  const pointer = useFramePointer({
    videoRef,
    rotated: forceLandscape,
    side: landscape.orientation,
    viewport,
    liveScroll: !isHostMobileLike,
    sendInput,
    menuOpen: bubble.menuOpen,
    closeMenu: bubble.closeMenu,
  });

  const handleEndSession = () => {
    sendSignal({ type: 'stop' });
    endSession();
  };

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'F11' && !isLocalMobile) {
      e.preventDefault();
      toggleFullscreen();
      return;
    }
    // Only keys typed at the viewer itself go to the host. Keys on the session bubble, its menu or the
    // soft-keyboard field bubble up here too, and were sent a second time (Enter on the bubble, or the
    // soft keyboard's Backspace, reached the host twice).
    if (e.target !== e.currentTarget) return;
    const input = inputForKey(e);
    if (!input) return;
    sendInput(input);
    if (input.action === 'key') e.preventDefault();
  };

  const handleSoftKeyboardChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    if (text) sendInput({ action: 'text', text });
    e.target.value = '';
  };

  const handleSoftKeyboardKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const key = editKey(e.key);
    if (!key) return;
    sendInput({ action: 'key', key });
    e.preventDefault();
  };

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video?.videoWidth || !video.videoHeight) return;
    const isLandscape = video.videoWidth >= video.videoHeight;
    setFrameIsLandscape((prev) => (prev === isLandscape ? prev : isLandscape));
  };

  const { connection, error } = state;
  const showFrame = connection === 'connected' || connection === 'reconnecting';

  return (
    <div
      tabIndex={0}
      onKeyDown={handleRootKeyDown}
      className={forceLandscape ? `rcv-viewer ${landscape.className}` : 'rcv-viewer'}
      style={forceLandscape ? { top: topInset, width: viewport.h, height: viewport.w } : { top: topInset }}
    >
      <SoftKeyboardInput
        inputRef={softKeyboard.inputRef}
        value=""
        onChange={handleSoftKeyboardChange}
        onKeyDown={handleSoftKeyboardKeyDown}
        onActiveChange={softKeyboard.setIsKeyboardActive}
      />

      {exitHint && <ExitHint />}

      {/* Edge-to-edge video. object-fit keeps the frame's aspect ratio, so letterbox bars fall inside this
          element; useFramePointer repeats the same fit for hit-testing. */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={handleLoadedMetadata}
        {...pointer}
        onContextMenu={(e) => e.preventDefault()}
        className={showFrame ? 'rcv-video' : 'rcv-video rcv-video--hidden'}
      />

      {!showFrame && <StreamPlaceholder connection={connection} error={error} deviceName={deviceName} />}
      {connection === 'reconnecting' && <ReconnectingNotice deviceName={deviceName} />}

      {/* Clicking outside closes the menu */}
      {bubble.menuOpen && <div className="rcv-backdrop" onClick={bubble.closeMenu} />}

      <SessionBubble
        left={bubble.position.x}
        top={bubble.position.y}
        menuOpen={bubble.menuOpen}
        dragging={bubble.dragging}
        connection={connection}
        handlers={bubble.handlers}
      />

      {bubble.menuOpen && (
        <SessionMenu
          left={bubble.menuPosition.x}
          top={bubble.menuPosition.y}
          deviceName={deviceName}
          connection={connection}
          onDone={bubble.closeMenu}
          keyboard={isLocalMobile ? { active: softKeyboard.isKeyboardActive, toggle: softKeyboard.toggleKeyboard } : undefined}
          sendNavKey={isHostMobileLike ? sendInput : undefined}
          onMinimize={onClose}
          orientation={isLocalMobile && !IS_TV
            ? { landscape: forceLandscape, toggle: () => setViewMode(forceLandscape ? 'portrait' : 'landscape') }
            : undefined}
          fullscreen={isLocalMobile ? undefined : { on: isFullscreen, toggle: toggleFullscreen }}
          onEnd={handleEndSession}
          secondScreen={secondScreen}
        />
      )}
    </div>
  );
};

export default RemoteControlViewer;
