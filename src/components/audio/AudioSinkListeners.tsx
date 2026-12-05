import React from 'react';
import { t } from '../../i18n';
import { AudioListenerRow } from '../AudioListenerRow';
import type { AudioListener } from '../../types/link';
import type { PeerDevice } from '../../types/peer';
import { DeviceTypeIcon } from './DeviceTypeIcon';
import { ToolError } from './AudioSessionParts';
import '../tooltabs/toolTabs.css';
import '../../i18n/en/tools';

interface AudioSinkListenersProps {
  listeners: AudioListener[];
  /** Paired devices, to draw a listener that is one of them by its type. */
  peers: Map<string, PeerDevice>;
  error: string | null;
  onKick: (id: string) => void;
  onBlock: (id: string) => void;
}

/** The host's list of who is listening, with a kick and a block for each. */
export const AudioSinkListeners: React.FC<AudioSinkListenersProps> = ({ listeners, peers, error, onKick, onBlock }) => {
  // A listener only reports its name, so a paired device is recognised by it; anyone else is drawn as a phone.
  const typeOf = (label: string) => Array.from(peers.values()).find((p) => p.name === label)?.deviceType ?? 'phone';
  return (
    <div className="tt-column">
      <div className="tt-subtitle">{t('tools.audio.listeners', { count: listeners.length })}</div>
      {listeners.length === 0 ? (
        <div className="tt-empty">{t('tools.audio.noListeners')}</div>
      ) : (
        <div className="tt-listeners custom-scrollbar">
          {listeners.map((l) => (
            <AudioListenerRow
              key={l.id}
              label={l.label}
              icon={<DeviceTypeIcon deviceType={typeOf(l.label)} />}
              onKick={() => onKick(l.id)}
              onBlock={() => onBlock(l.id)}
            />
          ))}
        </div>
      )}
      <ToolError message={error} small />
    </div>
  );
};
