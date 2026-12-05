import React, { useRef, useState } from 'react';
import { IS_ANDROID } from '../utils/platform';
import RecentPhotos from './RecentPhotos';
import LocateModal from './LocateModal';
import { ago, formatAccuracy, lastLocation } from '../utils/deviceLocation';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { t } from '../i18n';
import '../i18n/en/control';
import { activePlugins, isAllowedBy, notAllowedPlugins } from './deviceControl/plugins';
import { PluginIcon } from './deviceControl/PluginIcon';
import { PanelHeader } from './deviceControl/PanelHeader';
import { ActionSections } from './deviceControl/ActionSections';
import { VolumeSection } from './deviceControl/VolumeSection';
import { MediaSection } from './deviceControl/MediaSection';
import { DriveMountSection } from './deviceControl/DriveMountSection';
import type { DeviceControlPanelProps, PluginContext } from './deviceControl/types';
import './deviceControl/deviceControl.css';

const NO_COMMANDS = {};

// Features the other device has switched off for this one are left out above; this says which and where to
// turn them on (the permission is decided on that device, so there is no shortcut here).
const NotAllowedNote: React.FC<{ names: string[]; device: string }> = ({ names, device }) =>
  names.length === 0 ? null : (
    <p className="dc-not-allowed">{t('devices.panel.notAllowed', { name: device, features: names.join(', ') })}</p>
  );

// Control panel for one device, opened from ConnectionsTab.tsx: device status, actions and tools
// gated by the plugin registry (deviceControl/plugins.ts), volume, media controls and drive mounting.
const DeviceControlPanel: React.FC<DeviceControlPanelProps> = (props) => {
  const { deviceId, device, selectedSinks, mprisState, peerCommands, activeSpeedTestDeviceId, onClose, onPair } = props;
  const [locating, setLocating] = useState(false);

  const isLocalMobile = IS_ANDROID;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // Focus moves into the panel, Tab stays inside it, and Escape (or Back) closes it. A dialog opened on
  // top (Locate) takes over both while it is open.
  useDialogFocus(dialogRef);
  useEscapeAndBack(onClose);

  const offline = !device.connected;
  const isAllowed = (key: string) => isAllowedBy(device, key);

  const ctx: PluginContext = {
    onClose,
    onToggleRing: props.onToggleRing,
    onLock: props.onLock,
    onSpeedTest: props.onSpeedTest,
    onToggleFlashlight: props.onToggleFlashlight,
    onToggleDnd: props.onToggleDnd,
    onShowPresenter: props.onShowPresenter,
    onShowTouchpad: props.onShowTouchpad,
    onShowJoystick: props.onShowJoystick,
    onShowRemoteInput: props.onShowRemoteInput,
    onShowRemoteControl: props.onShowRemoteControl,
    onShowCamera: props.onShowCamera,
    onShowSecondScreen: props.onShowSecondScreen,
    onLocate: () => setLocating(true),
    activeSpeedTestDeviceId,
  };

  // Where this device was last seen (utils/deviceLocation.ts), shown while it is offline.
  const lastSeen = offline && device.deviceType !== 'tv' ? lastLocation(deviceId) : null;
  const canMount = !isLocalMobile && isAllowed('fileaccess');

  return (
    <>
    <div className="modal" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="device-panel-title"
        tabIndex={-1}
        className="modal-content dc-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <PanelHeader device={device} onClose={onClose} onRename={props.onRenameTrustedDevice} />

        {!device.trusted ? (
          <div className="dc-unpaired">
            <span className="dc-muted-text">{t('devices.panel.unpaired')}</span>
            <button
              type="button"
              className="dc-pair"
              onClick={() => {
                onPair(deviceId);
                onClose();
              }}
            >
              {t('devices.panel.pairDevice')}
            </button>
          </div>
        ) : (
          <>
            {/* Connection and speed-test state, announced as they change. */}
            <div aria-live="polite" className="sr-only">
              {activeSpeedTestDeviceId === deviceId ? t('devices.panel.speedTestRunning', { name: device.name }) : ''}
            </div>
            {offline && (
              <div role="status" className="dc-offline">
                {t('devices.panel.offline', { name: device.name })}
              </div>
            )}
            {lastSeen && (
              <button type="button" className="dc-action dc-last-seen" onClick={() => setLocating(true)}>
                <PluginIcon id="locate" />
                <span>
                  {t('devices.panel.lastSeen', { when: ago(lastSeen.time), accuracy: formatAccuracy(lastSeen.accuracy) })}
                </span>
              </button>
            )}
            {/* Disabled as a whole while offline: a fieldset disables every button and input in it. */}
            <fieldset disabled={offline} className={`dc-controls${offline ? ' dc-controls--offline' : ''}`}>
              <ActionSections
                deviceId={deviceId}
                device={device}
                plugins={activePlugins(device, ctx, isLocalMobile)}
                ctx={ctx}
                peerCommands={isAllowed('runcommand') ? peerCommands : NO_COMMANDS}
                isLocalMobile={isLocalMobile}
                onRunCommand={(key) => props.onRunCommandTrigger(deviceId, key)}
              />
              <NotAllowedNote names={notAllowedPlugins(device, ctx, isLocalMobile).map((p) => p.title(device))} device={device.name} />

              {isAllowed('systemvolume') && selectedSinks.length > 0 && (
                <VolumeSection
                  sinks={selectedSinks}
                  onSetVolume={(sink, volume) => props.onSetVolume(deviceId, sink, volume)}
                  onToggleMute={(sink) => props.onToggleMute(deviceId, sink)}
                />
              )}

              {isAllowed('mpris') && (
                <MediaSection state={mprisState} onPrev={props.onMprisPrev} onPlay={props.onMprisPlay} onNext={props.onMprisNext} />
              )}

              {canMount && <DriveMountSection deviceId={deviceId} driveLetter={device.driveLetter} />}

              {/* The newest photos on a phone, pulled on demand (desktop only) */}
              {canMount && device.deviceType === 'phone' && device.connected && <RecentPhotos deviceId={deviceId} />}
            </fieldset>
          </>
        )}
      </div>
    </div>
    {locating && (
      <LocateModal deviceId={deviceId} deviceName={device.name} online={!offline} onClose={() => setLocating(false)} />
    )}
    </>
  );
};

export default DeviceControlPanel;
