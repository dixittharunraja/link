import React from 'react';
import type { MprisState } from '../../types/peer';
import { t } from '../../i18n';
import '../../i18n/en/control';

interface MediaSectionProps {
  state: MprisState | null;
  onPrev: () => void;
  onPlay: () => void;
  onNext: () => void;
}

// Some players put a query string after the title (a stream URL); only the part before it is shown.
const trackTitle = (title?: string) => (title ? title.split('?')[0] : t('devices.panel.unknownTrack'));

/** What is playing on the device, with previous, play/pause and next. */
export const MediaSection: React.FC<MediaSectionProps> = ({ state, onPrev, onPlay, onNext }) => {
  const title = trackTitle(state?.title);
  const artist = state?.artist || t('devices.panel.unknownArtist');
  const playLabel = state?.isPlaying ? t('devices.panel.pause') : t('devices.panel.play');
  return (
    <div className="dc-block" role="group" aria-label={t('devices.panel.media')}>
      <div className="dc-media">
        <div className="dc-media-info">
          {/* The source app; the play/pause button already shows the state, the dot echoes it. */}
          {state?.player && (
            <div className="dc-media-player">
              <span aria-hidden="true" className={`dc-media-dot${state.isPlaying ? ' dc-media-dot--playing' : ''}`} />
              <span className="truncate" title={state.player}>{state.player}</span>
            </div>
          )}
          <div title={title} className="dc-media-title">{title}</div>
          <div title={artist} className="dc-media-artist">{artist}</div>
        </div>
        <div className="dc-media-controls">
          <button type="button" className="dc-media-btn" aria-label={t('devices.panel.previous')} title={t('devices.panel.previous')} onClick={onPrev}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
              <polygon points="19 20 9 12 19 4 19 20" />
              <line x1="5" y1="5" x2="5" y2="19" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            </svg>
          </button>
          <button type="button" className="dc-media-btn dc-media-play" aria-label={playLabel} title={playLabel} onClick={onPlay}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="var(--btn-primary-text)" aria-hidden="true">
              {state?.isPlaying ? (
                <>
                  <rect x="6" y="4" width="4" height="16" rx="1" />
                  <rect x="14" y="4" width="4" height="16" rx="1" />
                </>
              ) : (
                <polygon points="7.5 5 17.5 12 7.5 19" />
              )}
            </svg>
          </button>
          <button type="button" className="dc-media-btn" aria-label={t('devices.panel.next')} title={t('devices.panel.next')} onClick={onNext}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
              <polygon points="5 4 15 12 5 20 5 4" />
              <line x1="19" y1="5" x2="19" y2="19" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
};
