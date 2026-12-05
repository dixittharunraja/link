import React from 'react';
import { t, type MessageKey } from '../../i18n';
import { CONNECTION_LABELS, type ConnectionState } from './streamState';
import { CloseMenuIcon, MonitorIcon } from './viewerIcons';
import '../../i18n/en/tools';
import '../../i18n/en/remote';
import './remoteView.css';

/** The phone's "Back again to end" hint after a first Back. */
export const ExitHint: React.FC = () => (
  <div role="status" className="rcv-exit-hint">{t('remote.view.exitHint')}</div>
);

/** Shown instead of the video until the stream starts, or once it has failed. */
export const StreamPlaceholder: React.FC<{ connection: ConnectionState; error: MessageKey | null; deviceName: string }> = ({
  connection, error, deviceName,
}) => (
  <div className="rcv-placeholder">
    <div>
      <div className="rcv-placeholder-title">
        {connection === 'connecting' ? t('remote.view.connecting') : t('remote.view.disconnected')}
      </div>
      <div className="rcv-placeholder-detail">
        {error ? t(error) : t('tools.rcv.waitingAuth', { name: deviceName })}
      </div>
    </div>
  </div>
);

/** Shown over the last frame while the host is disconnected; the viewer resumes when it reconnects. */
export const ReconnectingNotice: React.FC<{ deviceName: string }> = ({ deviceName }) => (
  <div role="status" className="rcv-reconnecting">{t('tools.rcv.reconnecting', { name: deviceName })}</div>
);

export interface SessionBubbleProps {
  left: number;
  top: number;
  menuOpen: boolean;
  dragging: boolean;
  connection: ConnectionState;
  handlers: Pick<React.HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onKeyDown'>;
}

/**
 * The draggable session bubble. A div with role="button" rather than a button: it is dragged with a pointer,
 * and the keyboard (and a TV remote's OK) toggles the menu through `handlers.onKeyDown`.
 */
export const SessionBubble: React.FC<SessionBubbleProps> = ({ left, top, menuOpen, dragging, connection, handlers }) => {
  const className = ['rcv-bubble', menuOpen && 'rcv-bubble--open', dragging && 'rcv-bubble--dragging'].filter(Boolean).join(' ');
  return (
    <div
      {...handlers}
      role="button"
      tabIndex={0}
      aria-expanded={menuOpen}
      title={menuOpen ? t('tools.rcv.closeMenu') : t('tools.rcv.sessionControls')}
      aria-label={t('tools.rcv.sessionControlsState', { state: t(CONNECTION_LABELS[connection]) })}
      className={className}
      style={{ left, top }}
    >
      {menuOpen ? (
        <CloseMenuIcon />
      ) : (
        <div className="rcv-bubble-icon">
          <MonitorIcon />
          <div className={connection === 'connected' ? 'rcv-bubble-dot rcv-bubble-dot--live' : 'rcv-bubble-dot'} />
        </div>
      )}
    </div>
  );
};
