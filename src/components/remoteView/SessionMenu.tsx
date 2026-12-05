import React from 'react';
import { t, type MessageKey } from '../../i18n';
import type { RemoteControlInput } from '../../types/link';
import { CONNECTION_LABELS, type ConnectionState } from './streamState';
import {
  BackKeyIcon, EndIcon, FullscreenIcon, HomeKeyIcon, KeyboardIcon, LockKeyIcon, MinimizeIcon, OrientationIcon, RecentsKeyIcon,
} from './viewerIcons';
import '../../i18n/en/tools';
import './remoteView.css';

/** A phone host's navigation keys (Back, Home, Recents, Lock). */
const NAV_KEYS: { key: string; label: MessageKey; Icon: React.FC }[] = [
  { key: 'BACK', label: 'common.back', Icon: BackKeyIcon },
  { key: 'HOME', label: 'tools.rcv.home', Icon: HomeKeyIcon },
  { key: 'RECENTS', label: 'tools.rcv.recents', Icon: RecentsKeyIcon },
  { key: 'LOCK', label: 'tools.rcv.lock', Icon: LockKeyIcon },
];

const MenuItem: React.FC<{ onClick: () => void; variant?: 'active' | 'danger'; icon: React.ReactNode; label: string }> = ({
  onClick, variant, icon, label,
}) => (
  <button type="button" onClick={onClick} className={variant ? `rcv-item rcv-item--${variant}` : 'rcv-item'}>
    {icon}
    <span>{label}</span>
  </button>
);

export interface SessionMenuProps {
  left: number;
  top: number;
  deviceName: string;
  connection: ConnectionState;
  /** Every choice also closes the menu. */
  onDone: () => void;
  /** The phone's soft keyboard, when this device has one. */
  keyboard?: { active: boolean; toggle: () => void };
  /** Back/Home/Recents/Lock, for a phone or TV host. */
  sendNavKey?: (input: RemoteControlInput) => void;
  onMinimize: () => void;
  /** Portrait/landscape switch for a phone; `landscape` is the current layout. */
  orientation?: { landscape: boolean; toggle: () => void };
  /** Full screen for a computer. */
  fullscreen?: { on: boolean; toggle: () => void };
  onEnd: () => void;
  secondScreen: boolean;
}

/** The session controls the bubble opens. */
export const SessionMenu: React.FC<SessionMenuProps> = ({
  left, top, deviceName, connection, onDone, keyboard, sendNavKey, onMinimize, orientation, fullscreen, onEnd, secondScreen,
}) => {
  const live = connection === 'connected';
  const then = (action: () => void) => () => {
    onDone();
    action();
  };
  return (
    <div role="group" aria-label={t('tools.rcv.sessionControls')} className="rcv-menu" style={{ left, top }}>
      <div className="rcv-menu-header">
        <div className="rcv-menu-device">
          <div className={live ? 'rcv-menu-dot rcv-menu-dot--live' : 'rcv-menu-dot'} />
          <span className="truncate rcv-menu-name" title={deviceName}>{deviceName}</span>
        </div>
        <span role="status" className="rcv-menu-state">{t(CONNECTION_LABELS[connection])}</span>
      </div>

      <div className="rcv-menu-items">
        {keyboard && (
          <MenuItem
            onClick={then(keyboard.toggle)}
            variant={keyboard.active ? 'active' : undefined}
            icon={<KeyboardIcon />}
            label={keyboard.active ? t('tools.rcv.hideKeyboard') : t('tools.rcv.showKeyboard')}
          />
        )}

        {sendNavKey && (
          <div className="rcv-nav-keys">
            {NAV_KEYS.map(({ key, label, Icon }) => (
              <button key={key} type="button" className="rcv-nav-key" title={t(label)} aria-label={t(label)} onClick={() => sendNavKey({ action: 'key', key })}>
                <Icon />
              </button>
            ))}
          </div>
        )}

        <MenuItem onClick={then(onMinimize)} icon={<MinimizeIcon />} label={t('tools.rcv.minimize')} />

        {orientation && (
          <MenuItem
            onClick={then(orientation.toggle)}
            icon={<OrientationIcon toPortrait={orientation.landscape} />}
            label={orientation.landscape ? t('tools.rcv.portrait') : t('tools.rcv.landscape')}
          />
        )}

        {fullscreen && (
          <MenuItem
            onClick={then(fullscreen.toggle)}
            icon={<FullscreenIcon exit={fullscreen.on} />}
            label={fullscreen.on ? t('tools.rcv.exitFullscreen') : t('tools.rcv.fullscreen')}
          />
        )}

        <MenuItem
          onClick={then(onEnd)}
          variant="danger"
          icon={<EndIcon />}
          label={secondScreen ? t('tools.rcv.endExtend') : t('tools.rcv.endSession')}
        />
      </div>
    </div>
  );
};
