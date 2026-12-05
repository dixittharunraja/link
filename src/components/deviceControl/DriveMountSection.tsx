import React from 'react';
import { t } from '../../i18n';
import '../../i18n/en/control';
import { selectableLetters, useDriveMount } from './useDriveMount';

interface DriveMountSectionProps {
  deviceId: string;
  // The letter the device is mounted on now, if it is.
  driveLetter?: string;
}

/** Mounts the device as a drive on this PC, on a letter picked from the free ones. */
export const DriveMountSection: React.FC<DriveMountSectionProps> = ({ deviceId, driveLetter }) => {
  const { state, chooseLetter, toggleMount, setListOpen } = useDriveMount(deviceId, !!driveLetter);
  const current = state.preferred || driveLetter || '';
  const options = ['', ...selectableLetters(state, current)];

  return (
    <div className="dc-mount">
      <div>
        <div id="device-panel-mount" className="dc-mount-label">{t('devices.panel.mount')}</div>
        <div id="device-panel-mount-state" aria-live="polite" className="dc-mount-state">
          {driveLetter ? t('devices.panel.mountedOn', { letter: driveLetter }) : t('devices.panel.notMounted')}
        </div>
      </div>

      <div className="dc-mount-controls">
        <div className="dc-letter-picker">
          <button
            type="button"
            className="dc-letter-trigger"
            aria-haspopup="listbox"
            aria-expanded={state.listOpen}
            aria-label={t('devices.panel.driveLetter', { letter: current || t('devices.panel.autoDetect') })}
            onClick={() => setListOpen(!state.listOpen)}
          >
            <span>{current || t('devices.panel.autoDetect')}</span>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              stroke="currentColor"
              strokeWidth="2"
              fill="none"
              className={`dc-chevron${state.listOpen ? ' dc-chevron--open' : ''}`}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {state.listOpen && (
            <>
              <div className="dc-letter-backdrop" onClick={() => setListOpen(false)} />
              <div
                role="listbox"
                aria-label={t('devices.panel.driveLetterList')}
                // The open list owns the D-pad on a TV (tvNav) and Escape closes only it.
                data-tv-layer
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setListOpen(false);
                  }
                }}
                className="custom-scrollbar dc-letter-list"
              >
                {options.map((letter) => {
                  const selected = letter === current;
                  return (
                    <button
                      key={letter || 'auto'}
                      type="button"
                      role="option"
                      className={`btn-reset dc-letter-option${selected ? ' dc-letter-option--selected' : ''}`}
                      aria-selected={selected}
                      // "Automatic" is where the D-pad starts when no letter is picked.
                      data-tv-initial={letter === '' && selected ? '' : undefined}
                      onClick={() => void chooseLetter(letter)}
                    >
                      {letter || t('devices.panel.autoDetect')}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <label className="switch-container dc-mount-switch">
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              aria-checked={!!driveLetter}
              aria-labelledby="device-panel-mount"
              aria-describedby="device-panel-mount-state"
              aria-busy={state.busy || undefined}
              checked={!!driveLetter}
              disabled={state.busy}
              onChange={() => void toggleMount()}
            />
            <span className="slider" aria-hidden="true"></span>
          </span>
        </label>
      </div>
    </div>
  );
};
