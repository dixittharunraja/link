import React from 'react';
import { formatNumber, t } from '../../i18n';
import '../tooltabs/toolTabs.css';
import '../../i18n/en/tools';

export interface AudioStatsValues {
  latencyMs: number;
  bufferMs: number;
  underruns: number;
  dropped: number;
  clockSynced: boolean;
}

const ms = (value: number) => formatNumber(value, { style: 'unit', unit: 'millisecond' });

/** Playback telemetry while listening: each figure explains itself in its tooltip. */
export const AudioStats: React.FC<{ stats: AudioStatsValues }> = ({ stats }) => {
  const latency = ms(stats.latencyMs);
  // A figure that needs attention is tinted: an unsynced latency is not a real one, and any underrun or drop
  // means the buffer is wrong for how audio is arriving.
  const warn = (on: boolean) => (on ? 'tt-stat--warn' : undefined);
  return (
    <div role="group" aria-label={t('tools.audio.stats')} className="tt-stats">
      <span
        className={warn(!stats.clockSynced)}
        title={stats.clockSynced ? t('tools.audio.statPipelineHint') : t('tools.audio.statPipelineUnsyncedHint')}
      >
        {stats.clockSynced ? t('tools.audio.statPipeline', { latency }) : t('tools.audio.statPipelineUnsynced', { latency })}
      </span>
      <span title={t('tools.audio.statBufferHint')}>{t('tools.audio.statBuffer', { buffer: ms(stats.bufferMs) })}</span>
      <span className={warn(stats.underruns > 0)} title={t('tools.audio.statUnderrunsHint')}>
        {t('tools.audio.statUnderruns', { count: stats.underruns })}
      </span>
      <span className={warn(stats.dropped > 0)} title={t('tools.audio.statDroppedHint')}>
        {t('tools.audio.statDropped', { count: stats.dropped })}
      </span>
    </div>
  );
};
