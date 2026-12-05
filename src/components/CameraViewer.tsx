import React, { useEffect, useId, useRef } from 'react';
import { formatNumber, t, type MessageKey } from '../i18n';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { cameraManager, useCameraManager } from '../utils/cameraManager';
import { useCameraPreview } from './remoteView/useCameraPreview';
import { useTitleBarInset } from './remoteView/useTitleBarInset';
import '../i18n/en/tools';
import './remoteView/camera.css';

interface CameraViewerProps {
  deviceId: string;
  deviceName: string;
  onClose: () => void;
}

// The size Rust makes the preview (PREVIEW_WIDTH in camera_rx.rs), so it is drawn without scaling twice.
const PREVIEW_W = 960;
const PREVIEW_H = 540;

/** One choice of a setting, shown pressed (and green) while it is the current one. */
const Segment: React.FC<{ on: boolean; onClick: () => void; title?: string; children: React.ReactNode }> = ({ on, onClick, title, children }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={on}
    title={title}
    className={on ? 'cam-btn cam-btn--segment cam-btn--on' : 'cam-btn cam-btn--segment'}
  >
    {children}
  </button>
);

type ConfigPatch = Parameters<typeof cameraManager.setConfig>[0];
const setConfig = (patch: ConfigPatch) => () => cameraManager.setConfig(patch);

// Why the phone's camera is not showing, by session phase; any other phase is still connecting.
const FAILURE_MESSAGES: Partial<Record<string, MessageKey>> = {
  denied: 'tools.cam.denied',
  unavailable: 'tools.cam.unavailable',
  ended: 'tools.cam.ended',
};

// Settings and live preview for the phone's camera as other programs see it (its name in other programs comes from the manager).
// The preview is a downscaled copy of the picture Rust sends to the virtual camera, so mirror, fit and
// zoom here are exactly what a meeting app gets. The connection lives in the camera manager and is
// shared with the virtual webcam: closing this panel never interrupts a program that is using it.
const CameraViewer: React.FC<CameraViewerProps> = ({ deviceId, deviceName, onClose }) => {
  const snap = useCameraManager();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The app's title bar sits above everything, so start below it.
  const topInset = useTitleBarInset();

  useEffect(() => {
    cameraManager.acquire('preview', deviceId);
    return () => cameraManager.release('preview');
  }, [deviceId]);

  // The manager may still be on another phone for a moment after this panel opens.
  const mine = snap.deviceId === deviceId;
  const phase = mine ? snap.phase : 'connecting';
  const cfg = snap.config;
  const live = phase === 'live';
  const failure = FAILURE_MESSAGES[phase];
  const failed = failure !== undefined;
  useCameraPreview(canvasRef, live);

  const message = failure ? t(failure, { name: deviceName }) : t('tools.cam.waiting');
  const zoomText = `${formatNumber(cfg.zoom, { maximumFractionDigits: 1, minimumFractionDigits: 1 })}×`;
  const footer = snap.virtualError
    || (!snap.supported ? t('tools.cam.virtualUnavailable')
      : snap.virtualEnabled ? t('tools.cam.virtualOn', { name: snap.cameraName }) : t('tools.cam.virtualOff'));

  // A full-screen dialog: focus moves in, Tab stays inside, Escape/back closes it.
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useDialogFocus(dialogRef);
  useEscapeAndBack(onClose);

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="cam-dialog" style={{ top: topInset }}>
      <div className="cam-bar">
        <h2 id={titleId} className="cam-title">
          <span className="truncate" title={deviceName}>{t('tools.cam.title', { name: deviceName })}</span>
          <span role="status" className={live ? 'cam-state cam-state--live' : 'cam-state'}>
            {live ? t('tools.cam.live') : phase === 'connecting' ? t('tools.connecting') : ''}
          </span>
        </h2>
        {failed && (
          <button type="button" onClick={() => cameraManager.retry()} className="cam-btn">
            {t('common.retry')}
          </button>
        )}
        <button type="button" onClick={onClose} className="cam-btn">
          {t('common.close')}
        </button>
      </div>

      <div className="cam-stage">
        <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} className="cam-canvas" />
        {!live && (
          <div role={failed ? 'alert' : 'status'} className="cam-message">
            {message}
          </div>
        )}
      </div>

      <div className="cam-controls">
        <div className="cam-zoom">
          <span className="cam-zoom-label" aria-hidden="true">{t('tools.cam.zoom')}</span>
          <input
            type="range"
            min={snap.zoomMin}
            max={snap.zoomMax}
            step={0.1}
            value={cfg.zoom}
            onChange={(e) => cameraManager.setConfig({ zoom: parseFloat(e.target.value) })}
            className="cam-zoom-range"
            aria-label={t('tools.cam.zoom')}
            aria-valuetext={zoomText}
          />
          <span className="cam-zoom-value">{zoomText}</span>
        </div>

        {snap.hasFront && (
          <div role="group" aria-label={t('tools.cam.lens')} className="cam-group">
            <Segment on={!cfg.front} onClick={setConfig({ front: false })}>{t('tools.cam.back')}</Segment>
            <Segment on={cfg.front} onClick={setConfig({ front: true })}>{t('tools.cam.front')}</Segment>
          </div>
        )}

        <div role="group" aria-label={t('tools.cam.framing')} className="cam-group">
          <Segment on={!cfg.fill} onClick={setConfig({ fill: false })} title={t('tools.cam.fitHint')}>{t('tools.cam.fit')}</Segment>
          <Segment on={cfg.fill} onClick={setConfig({ fill: true })} title={t('tools.cam.fillHint')}>{t('tools.cam.fill')}</Segment>
        </div>

        <Segment on={cfg.mirror} onClick={setConfig({ mirror: !cfg.mirror })}>{t('tools.cam.mirror')}</Segment>
        <button type="button" onClick={() => cameraManager.resetConfig()} className="cam-btn">
          {t('tools.cam.reset')}
        </button>
      </div>

      <div className={snap.virtualError ? 'cam-footer cam-footer--error' : 'cam-footer'} role={snap.virtualError ? 'alert' : undefined}>
        {footer}
      </div>
    </div>
  );
};

export default CameraViewer;
