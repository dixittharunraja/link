import React from 'react';
import type { VolumeSink } from '../../types/peer';
import { formatPercent, t } from '../../i18n';
import '../../i18n/en/control';

interface VolumeSectionProps {
  sinks: VolumeSink[];
  onSetVolume: (sinkName: string, volume: number) => void;
  onToggleMute: (sinkName: string) => void;
}

const SPEAKER = 'M11 5L6 9H2v6h4l5 4V5z';

const StreamIcon: React.FC<{ muted?: boolean; children: React.ReactNode }> = ({ muted, children }) => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke={muted ? 'var(--danger-text)' : 'var(--text-muted)'}
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const SpeakerIcon: React.FC<{ muted?: boolean }> = ({ muted }) => (
  <StreamIcon muted={muted}>
    <path d={SPEAKER} />
    {muted ? (
      <>
        <line x1="23" y1="9" x2="17" y2="15" />
        <line x1="17" y1="9" x2="23" y2="15" />
      </>
    ) : (
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    )}
  </StreamIcon>
);

// The end of a stream's row: a mute toggle, or a dimmed icon for streams that cannot be muted, so
// every row lines up.
const StreamEnd: React.FC<{ sink: VolumeSink; onToggleMute: (sinkName: string) => void }> = ({ sink, onToggleMute }) => {
  if (sink.name === 'alarm') {
    return (
      <span title={t('devices.panel.alarmNoMute')} className="dc-stream-icon dc-stream-icon--alarm">
        <SpeakerIcon />
      </span>
    );
  }
  if (sink.name === 'brightness') {
    return (
      <span title={t('devices.panel.brightness')} className="dc-stream-icon dc-stream-icon--brightness">
        <StreamIcon>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </StreamIcon>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="dc-mute"
      aria-label={t('devices.panel.muteNamed', { name: sink.description })}
      aria-pressed={!!sink.muted}
      onClick={() => onToggleMute(sink.name)}
      title={sink.muted ? t('devices.panel.unmute') : t('devices.panel.mute')}
    >
      <SpeakerIcon muted={sink.muted} />
    </button>
  );
};

/** One slider per audio stream (and screen brightness) of the device. */
export const VolumeSection: React.FC<VolumeSectionProps> = ({ sinks, onSetVolume, onToggleMute }) => (
  <div className="dc-block">
    <h3 className="dc-section-title">{t('devices.panel.volume')}</h3>
    <div className="dc-stack">
      {sinks.map((sink) => {
        const fraction = sink.volume / (sink.maxVolume || 100);
        // The filled part of the track, drawn by the slider's background gradient.
        const fill = { '--dc-fill': `${Math.round(fraction * 100)}%` } as React.CSSProperties;
        return (
          <div key={sink.name} className="dc-volume-row">
            <span title={sink.description} className="dc-volume-name">
              {sink.description}
            </span>
            <input
              type="range"
              min="0"
              max={sink.maxVolume || 100}
              value={sink.volume}
              onChange={(e) => onSetVolume(sink.name, parseInt(e.target.value, 10))}
              className={`volume-slider dc-volume-slider${sink.muted ? ' dc-volume-slider--muted' : ''}`}
              style={fill}
              aria-label={sink.description}
              aria-valuetext={formatPercent(fraction)}
            />
            <span aria-hidden="true" className="dc-volume-value">
              {formatPercent(fraction)}
            </span>
            <div className="dc-volume-end">
              <StreamEnd sink={sink} onToggleMute={onToggleMute} />
            </div>
          </div>
        );
      })}
    </div>
  </div>
);
