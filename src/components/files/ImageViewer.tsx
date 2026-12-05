import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { useTitleBarInset } from '../remoteView/useTitleBarInset';
import { t } from '../../i18n';
import '../../i18n/en/files';
import './files.css';

/** A sideways stroke at least this long (CSS px) turns the picture on a touch screen. */
const SWIPE_MIN_PX = 50;
/** How much a double tap or double click enlarges the picture. */
const ZOOM = 2.5;

const NavButton: React.FC<{ side: 'left' | 'right'; onClick: () => void }> = ({ side, onClick }) => (
  <button
    type="button"
    onClick={(e) => { e.stopPropagation(); onClick(); }}
    title={side === 'left' ? t('files.previousImage') : t('files.nextImage')}
    aria-label={side === 'left' ? t('files.previousImage') : t('files.nextImage')}
    className={`fxf-viewer-btn fxf-viewer-nav fxf-${side}`}
  >
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {side === 'left' ? <polyline points="15 18 9 12 15 6"/> : <polyline points="9 18 15 12 9 6"/>}
    </svg>
  </button>
);

/** Link's full-screen image viewer on the PC, phone and TV (see useImageViewer). `url` is a small
 *  device-made preview held in previewCache, or the full picture; either way it is owned elsewhere, so
 *  nothing is revoked here.
 *
 *  Arrow keys (and the TV remote's left/right) step through the pictures, a sideways swipe does on a touch
 *  screen, and a double tap or double click zooms in, after which the picture pans by dragging. */
const ImageViewer: React.FC<{
  url: string | null;
  name: string;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  hasMultiple: boolean;
  /** The grid's cached thumbnail, shown blurred until the real image arrives, so nothing is blank. */
  placeholder?: string | null;
  /** Set while a preview is showing and the full picture can be shown; loads it. */
  onFullQuality?: () => void;
  /** The picture cannot be shown here. */
  failed?: boolean;
}> = ({ url, name, onClose, onPrev, onNext, hasMultiple, placeholder, onFullQuality, failed }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  // The desktop title bar (z-index 50000) is drawn above this viewer, so the viewer starts below it;
  // otherwise the picture's name, Full quality and Close sat behind the bar. 0 on the phone and TV.
  const titleBarInset = useTitleBarInset();
  // The picture's width while zoomed in (ZOOM times its fitted width), or null while it is whole.
  const [zoomWidth, setZoomWidth] = useState<number | null>(null);
  const zoomed = zoomWidth !== null;
  // Where a zoom was asked for, as a fraction of the picture, so that spot stays under the finger.
  const zoomAt = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  // A swipe ends with a click on the backdrop, which would close the viewer.
  const swiped = useRef(false);
  const lastTap = useRef(0);
  // Escape and Android back close the viewer; focus moves in, stays in, and returns on close.
  useEscapeAndBack(onClose);
  useDialogFocus(dialogRef);

  // A new picture starts whole.
  useEffect(() => setZoomWidth(null), [url]);

  useEffect(() => {
    // Captured on window, before the TV's focus navigation (tvNav, on document) turns left and right
    // into a focus move between the viewer's buttons.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!hasMultiple || zoomed || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowLeft') onPrev();
      else onNext();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onPrev, onNext, hasMultiple, zoomed]);

  // After zooming in, scroll so the tapped spot is in the middle.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!zoomed || !stage) return;
    stage.scrollLeft = zoomAt.current.x * stage.scrollWidth - stage.clientWidth / 2;
    stage.scrollTop = zoomAt.current.y * stage.scrollHeight - stage.clientHeight / 2;
  }, [zoomed]);

  const toggleZoom = (img: HTMLElement, clientX: number, clientY: number) => {
    const box = img.getBoundingClientRect();
    if (zoomed || box.width <= 0 || box.height <= 0) {
      setZoomWidth(null);
      return;
    }
    zoomAt.current = { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height };
    setZoomWidth(box.width * ZOOM);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    swiped.current = false;
    touchStart.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || zoomed || !hasMultiple) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped.current = true;
      if (dx > 0) onPrev();
      else onNext();
    }
  };

  // Touch screens send no dblclick reliably, so two taps close together count as one.
  const onImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    e.stopPropagation();
    if (swiped.current) return;
    const now = e.timeStamp;
    if (now - lastTap.current < 300) {
      lastTap.current = 0;
      toggleZoom(e.currentTarget, e.clientX, e.clientY);
    } else {
      lastTap.current = now;
    }
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-tv-layer
      onClick={() => {
        if (swiped.current) swiped.current = false;
        else onClose();
      }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      className="fxf-viewer"
      style={titleBarInset ? ({ top: titleBarInset, '--viewer-top': `${titleBarInset}px` } as React.CSSProperties) : undefined}
    >
      <div className="fxf-viewer-bar">
        <h2 id={titleId} className="truncate fxf-viewer-title" title={name}>{name}</h2>
        {onFullQuality && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onFullQuality(); }}
            title={t('files.fullQualityTitle')}
            className="fxf-viewer-btn fxf-viewer-action"
          >
            {t('files.fullQuality')}
          </button>
        )}
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          title={t('common.close')}
          aria-label={t('common.close')}
          className="fxf-viewer-btn fxf-viewer-close"
        >
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
      {hasMultiple && !zoomed && <NavButton side="left" onClick={onPrev} />}
      {hasMultiple && !zoomed && <NavButton side="right" onClick={onNext} />}
      {url ? (
        <div ref={stageRef} className={zoomed ? 'fxf-viewer-stage fxf-viewer-stage--zoomed' : 'fxf-viewer-stage'}>
          <img
            key={url}
            src={url}
            alt={name}
            title={t('files.zoomHint')}
            onClick={onImageClick}
            onDoubleClick={(e) => {
              // A mouse double click: the two clicks above already toggled it.
              e.stopPropagation();
            }}
            className="fxf-viewer-img"
            draggable={false}
            style={zoomWidth !== null ? { width: zoomWidth } : undefined}
          />
        </div>
      ) : failed ? (
        <span role="alert" className="fxf-viewer-status">{t('files.cannotShowImage')}</span>
      ) : placeholder ? (
        <img src={placeholder} alt="" className="fxf-viewer-img fxf-viewer-placeholder" />
      ) : (
        <span role="status" className="fxf-viewer-status">{t('common.loading')}</span>
      )}
    </div>
  );
};

export default ImageViewer;
