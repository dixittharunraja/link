import React from 'react';
import { formatNumber, t } from '../../i18n';
import { IconButton } from '../RemoteIcons';
import type { VolumeSink } from '../../types/peer';
import { BackIcon, BackspaceIcon, HomeIcon, MenuIcon, PlayPauseIcon, VolumeDownIcon, VolumeUpIcon } from './KeyboardIcons';
import '../../i18n/en/tools';

/** How big the pad's keys are: a desktop dialog, a phone held upright, or a phone held sideways. */
export type PadSize = 'desktop' | 'phone' | 'sideways';
type SendKey = (key: string) => void;

// The D-pad screen's icon-only keys have a fixed size so the row wraps evenly. IconButton (shared with the
// other overlays) is styled through its style prop, so these stay objects rather than classes.
export const NAV_KEY_STYLE: React.CSSProperties = { width: 48, height: 40, padding: 0 };
const VOLUME_STEP_STYLE: React.CSSProperties = { ...NAV_KEY_STYLE, width: 40, flexShrink: 0 };

const padClass = (size: PadSize) => `ov-pad ov-pad--${size}`;

/** The arrows around OK, as on a TV remote. */
export const DpadPad: React.FC<{ size: PadSize; onKey: SendKey }> = ({ size, onKey }) => {
  const arrow = (key: string, label: string, glyph: string) => (
    <button type="button" className="ov-key" onClick={() => onKey(key)} title={label} aria-label={label}>{glyph}</button>
  );
  return (
    <div className={padClass(size)}>
      <div />
      {arrow('DPAD_UP', t('tools.kbd.up'), '▲')}
      <div />
      {arrow('DPAD_LEFT', t('tools.kbd.left'), '◀')}
      <button
        type="button"
        className="ov-key ov-key--accent"
        onClick={() => onKey('DPAD_CENTER')}
        title={t('tools.kbd.ok')}
        aria-label={t('tools.kbd.ok')}
      >
        {t('tools.kbd.okKey')}
      </button>
      {arrow('DPAD_RIGHT', t('tools.kbd.right'), '▶')}
      <div />
      {arrow('DPAD_DOWN', t('tools.kbd.down'), '▼')}
      <div />
    </div>
  );
};

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** Channel numbers, PINs and codes: digits go to the focused field as typed text; ⌫ and OK are the keyboard's keys. */
export const NumberPad: React.FC<{ size: PadSize; onKey: SendKey; onText: (text: string) => void }> = ({ size, onKey, onText }) => {
  const numKey = (label: React.ReactNode, onClick: () => void, title: string, accent = false) => (
    <button
      key={title}
      type="button"
      className={accent ? 'ov-key ov-key--num ov-key--accent' : 'ov-key ov-key--num'}
      onClick={onClick}
      title={title}
      aria-label={title}
    >
      {label}
    </button>
  );
  return (
    <div className={padClass(size)}>
      {DIGITS.map((d) => numKey(d, () => onText(d), d))}
      {numKey(<BackspaceIcon />, () => onKey('DELETE'), t('tools.kbd.delete'))}
      {numKey('0', () => onText('0'), '0')}
      {numKey(t('tools.kbd.okKey'), () => onKey('ENTER'), t('tools.kbd.enter'), true)}
    </div>
  );
};

/** Above the pad, as on a TV remote: Back, Home, Menu. */
export const SystemKeys: React.FC<{ onKey: SendKey }> = ({ onKey }) => (
  <div className="ov-keyrow">
    <IconButton title={t('common.back')} onClick={() => onKey('BACK')} style={NAV_KEY_STYLE}><BackIcon /></IconButton>
    <IconButton title={t('tools.rcv.home')} onClick={() => onKey('HOME')} style={NAV_KEY_STYLE}><HomeIcon /></IconButton>
    <IconButton title={t('tools.kbd.menu')} onClick={() => onKey('MENU')} style={NAV_KEY_STYLE}><MenuIcon /></IconButton>
  </div>
);

interface ActionKeysProps {
  keyboardButton: React.ReactNode;
  numpad: boolean;
  onToggleNumpad: () => void;
  onKey: SendKey;
}

/** Below the pad: typing, playback, and the switch between arrows and numbers. */
export const ActionKeys: React.FC<ActionKeysProps> = ({ keyboardButton, numpad, onToggleNumpad, onKey }) => (
  <div className="ov-keyrow">
    {keyboardButton}
    <IconButton title={t('tools.kbd.playPause')} onClick={() => onKey('PLAY_PAUSE')} style={NAV_KEY_STYLE}><PlayPauseIcon /></IconButton>
    <IconButton title={t('tools.kbd.numberPad')} onClick={onToggleNumpad} active={numpad} style={NAV_KEY_STYLE}>
      <span className="ov-numpad-glyph" aria-hidden="true">{numpad ? '✥' : '123'}</span>
    </IconButton>
  </div>
);

interface VolumeControlProps {
  mediaVolume?: VolumeSink;
  onSetVolume?: (sinkName: string, volume: number) => void;
  /** The target's volume keys. Without them (a PC) the steps move the slider instead. */
  onKey?: SendKey;
}

const STEP = 5;

/** A slider when the target shares its media volume; otherwise a label between the step keys. */
export const VolumeControl: React.FC<VolumeControlProps> = ({ mediaVolume, onSetVolume, onKey }) => {
  const max = mediaVolume?.maxVolume || 100;
  const percent = mediaVolume ? Math.round((mediaVolume.volume / max) * 100) : 0;
  const step = (direction: 1 | -1) => {
    if (onKey) onKey(direction > 0 ? 'VOLUME_UP' : 'VOLUME_DOWN');
    else if (mediaVolume && onSetVolume) {
      onSetVolume(mediaVolume.name, Math.max(0, Math.min(max, mediaVolume.volume + direction * Math.max(1, Math.round((max * STEP) / 100)))));
    }
  };
  return (
    <div className="ov-volume">
      <IconButton title={t('tools.kbd.volumeDown')} onClick={() => step(-1)} style={VOLUME_STEP_STYLE}><VolumeDownIcon /></IconButton>
      {mediaVolume && onSetVolume ? (
        <>
          <input
            type="range"
            min="0"
            max={max}
            value={mediaVolume.volume}
            onChange={(e) => onSetVolume(mediaVolume.name, parseInt(e.target.value, 10))}
            className="volume-slider ov-volume-slider"
            aria-label={t('tools.volume')}
            // The filled part of the track follows the value, and a muted level is dimmed.
            style={{
              opacity: mediaVolume.muted ? 0.45 : 1,
              background: `linear-gradient(to right, var(--accent-color) ${percent}%, var(--slider-track) ${percent}%)`,
            }}
          />
          <span className="ov-volume-value">{formatNumber(percent / 100, { style: 'percent' })}</span>
        </>
      ) : (
        <span className="ov-volume-label">{t('tools.volume')}</span>
      )}
      <IconButton title={t('tools.kbd.volumeUp')} onClick={() => step(1)} style={VOLUME_STEP_STYLE}><VolumeUpIcon /></IconButton>
    </div>
  );
};
