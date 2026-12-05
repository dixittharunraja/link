import React, { useCallback, useId, useState } from 'react';
import { t } from '../../i18n';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import '../tooltabs/toolTabs.css';
import '../../i18n/en/tools';

export interface OutputDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

interface OutputDeviceDropdownProps {
  devices: OutputDevice[];
  /** '' is the system's default playback device. */
  selectedId: string;
  onSelect: (id: string) => void;
}

const CheckIcon: React.FC = () => (
  <svg className="tt-option-check" aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const deviceName = (d: OutputDevice) => (d.isDefault ? t('tools.audio.defaultSuffix', { name: d.name }) : d.name);

/** Which playback device Audio Sink captures, as a button that opens a list of the devices. */
export const OutputDeviceDropdown: React.FC<OutputDeviceDropdownProps> = ({ devices, selectedId, onSelect }) => {
  const [open, setOpen] = useState(false);
  // The list closes with Escape/back before the tool dialog does.
  const close = useCallback(() => setOpen(false), []);
  useEscapeAndBack(close, open);
  const labelId = useId();
  const defaultLabel = t('tools.audio.defaultDevice');
  const selected = devices.find((d) => d.id === selectedId);

  const choose = (id: string) => {
    setOpen(false);
    onSelect(id);
  };

  const option = (id: string, label: string, title?: string) => {
    const isSelected = selectedId === id;
    return (
      <button key={id || 'default'} type="button" role="option" aria-selected={isSelected} title={title} className="tt-option" onClick={() => choose(id)}>
        <span className="tt-option-label">{label}</span>
        {isSelected && <CheckIcon />}
      </button>
    );
  };

  return (
    <div className="tt-field">
      <span id={labelId} className="tt-field-label">{t('tools.audio.outputDevice')}</span>
      <button
        type="button"
        className="tt-select"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${labelId}-value`}
        onClick={() => setOpen(!open)}
      >
        <span id={`${labelId}-value`} className="tt-select-value" title={selected?.name}>
          {selected ? deviceName(selected) : defaultLabel}
        </span>
        <svg
          className={open ? 'tt-chevron tt-chevron--open' : 'tt-chevron'}
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          stroke="currentColor"
          strokeWidth="2"
          fill="none"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <>
          <div className="tt-backdrop" onClick={close} />
          <div className="tt-listbox custom-scrollbar" role="listbox" aria-labelledby={labelId}>
            {option('', defaultLabel)}
            {devices.map((dev) => option(dev.id, deviceName(dev), dev.name))}
          </div>
        </>
      )}
    </div>
  );
};
