import React, { useCallback, useEffect, useState } from 'react';
import { formatNumber, t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { link as linkApi } from '../../bridge/link';
import type { LocalOutput, LocalOutputs as LocalOutputsState } from '../../types/link';
import { ToolError, ToolText } from './AudioSessionParts';

const MAX_DELAY_MS = 500;

/** One labelled slider in an output's controls: label, track, value. */
const Control: React.FC<{ label: string; name: string; value: number; valueText: string; min: number; max: number; step: number; onChange: (v: number) => void }> = ({ label, name, value, valueText, min, max, step, onChange }) => (
  <>
    <span className="tt-output-label" aria-hidden="true">{label}</span>
    <input
      type="range"
      className="tt-volume-slider"
      aria-label={t('tools.localOutputs.controlFor', { control: label, name })}
      aria-valuetext={valueText}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
    <span className="tt-output-value">{valueText}</span>
  </>
);

/** One output: its name and switch, and while it plays, its delay (to line it up with the others) and volume. */
const OutputRow: React.FC<{ output: LocalOutput; busy: boolean; onToggle: () => void; onChange: (delayMs: number, volume: number) => void }> = ({ output, busy, onToggle, onChange }) => {
  const nameId = `local-output-${output.id}`;
  const ms = t('tools.localOutputs.ms', { value: output.delayMs });
  const percent = formatNumber(output.volume, { style: 'percent', maximumFractionDigits: 0 });
  return (
    <div className="tt-output">
      <div className="tt-output-head">
        <span id={nameId} className="tt-output-name">{output.name}</span>
        <label className="switch-container tt-output-switch">
          <span className="switch">
            <input type="checkbox" role="switch" aria-labelledby={nameId} aria-checked={output.on} checked={output.on} disabled={busy} onChange={onToggle} />
            <span className="slider" aria-hidden="true"></span>
          </span>
        </label>
      </div>
      {output.on && (
        <div className="tt-output-controls">
          <Control label={t('tools.localOutputs.delay')} name={output.name} value={output.delayMs} valueText={ms} min={0} max={MAX_DELAY_MS} step={10} onChange={(d) => onChange(d, output.volume)} />
          <Control label={t('tools.volume')} name={output.name} value={output.volume} valueText={percent} min={0} max={2} step={0.05} onChange={(v) => onChange(output.delayMs, v)} />
        </div>
      )}
    </div>
  );
};

/** This PC's sound copied to more of its own outputs, so several headphones play at once. */
export const LocalOutputs: React.FC = () => {
  const [state, setState] = useState<LocalOutputsState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    Promise.resolve(linkApi.getLocalOutputs()).then(setState).catch((e: unknown) => setError(errorMessage(e)));
  }, []);
  // Headphones connected while Link was in the background show up when the window comes back.
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const update = (id: string, change: Partial<LocalOutput>) =>
    setState((s) => s && { ...s, outputs: s.outputs.map((o) => (o.id === id ? { ...o, ...change } : o)) });

  const toggle = async (output: LocalOutput) => {
    setBusy(output.id);
    setError(null);
    try {
      await linkApi.setLocalOutput(output.id, !output.on, output.delayMs, output.volume);
      update(output.id, { on: !output.on });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  // Sliders send many values while dragged; a failed one is only logged, the next one wins.
  const change = (output: LocalOutput, delayMs: number, volume: number) => {
    update(output.id, { delayMs, volume });
    Promise.resolve(linkApi.setLocalOutput(output.id, output.on, delayMs, volume)).catch((e: unknown) =>
      console.warn('Local output change failed:', errorMessage(e)));
  };

  if (!state) return null;
  return (
    <div className="tt-section">
      <div>
        <ToolText kind="title">{t('tools.localOutputs.title')}</ToolText>
        <ToolText kind="hint">
          {state.source ? t('tools.localOutputs.hint', { name: state.source }) : t('tools.localOutputs.hintNoSource')}
        </ToolText>
      </div>
      {state.outputs.length === 0 ? (
        <div className="tt-empty">{t('tools.localOutputs.none')}</div>
      ) : (
        <div className="tt-outputs">
          {state.outputs.map((o) => (
            <OutputRow key={o.id} output={o} busy={busy === o.id} onToggle={() => void toggle(o)} onChange={(d, v) => change(o, d, v)} />
          ))}
        </div>
      )}
      <ToolError message={error} />
      <div className="tt-hint">{t('tools.localOutputs.tips')}</div>
    </div>
  );
};
