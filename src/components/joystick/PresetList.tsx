import React, { useReducer } from 'react';
import { t } from '../../i18n';
import type { CustomPreset } from '../../types/joystick';
import '../../i18n/en/tools';
import '../../i18n/en/joystick';

/** Which custom-preset row is being renamed or is armed for deletion; at most one of each. */
export interface PresetRowState {
  renamingId: string | null;
  renameValue: string;
  // Two-tap delete: the first tap arms one row, the second deletes. Arming another row cancels it.
  confirmDeleteId: string | null;
}

export type PresetRowAction =
  | { type: 'startRename'; id: string; name: string }
  | { type: 'editName'; value: string }
  | { type: 'endRename' }
  | { type: 'armDelete'; id: string }
  | { type: 'disarmDelete' };

export const initialPresetRowState: PresetRowState = { renamingId: null, renameValue: '', confirmDeleteId: null };

export function presetRowReducer(state: PresetRowState, action: PresetRowAction): PresetRowState {
  switch (action.type) {
    case 'startRename':
      return { ...state, renamingId: action.id, renameValue: action.name };
    case 'editName':
      return { ...state, renameValue: action.value };
    case 'endRename':
      return { ...state, renamingId: null };
    case 'armDelete':
      return { ...state, confirmDeleteId: action.id };
    case 'disarmDelete':
      return { ...state, confirmDeleteId: null };
  }
}

export const builtinLayoutName = (id: 'classic' | 'driving') =>
  (id === 'classic' ? t('joystick.layoutClassic') : t('joystick.layoutDriving'));

interface PresetListProps {
  layout: string;
  customPresets: CustomPreset[];
  onLayoutChange: (layout: string) => void;
  onCreatePreset: () => void;
  onDeletePreset: (id: string) => void;
  onRenamePreset: (id: string, name: string) => void;
  /** Activates the preset and enters edit mode. */
  onEditPreset: (id: string) => void;
}

const rowClass = (active: boolean) => (active ? 'jo-preset-row jo-preset-row--active' : 'jo-preset-row');

/** Presets: switch, create, rename, delete. The built-in layouts cannot be renamed or deleted. */
export const PresetList: React.FC<PresetListProps> = ({
  layout, customPresets, onLayoutChange, onCreatePreset, onDeletePreset, onRenamePreset, onEditPreset,
}) => {
  const [rows, dispatch] = useReducer(presetRowReducer, initialPresetRowState);

  const commitRename = () => {
    const name = rows.renameValue.trim();
    if (rows.renamingId && name) onRenamePreset(rows.renamingId, name);
    dispatch({ type: 'endRename' });
  };

  const renderConfirm = (p: CustomPreset) => (
    <>
      <span role="alert" className="jo-preset-confirm">{t('tools.joy.deleteConfirm', { name: p.name })}</span>
      <div className="jo-inline jo-inline--tight">
        <button type="button" className="jo-small-btn" onClick={() => dispatch({ type: 'disarmDelete' })}>{t('common.cancel')}</button>
        <button
          type="button"
          className="jo-small-btn jo-small-btn--confirm"
          onClick={() => { onDeletePreset(p.id); dispatch({ type: 'disarmDelete' }); }}
        >
          {t('tools.joy.confirmDelete')}
        </button>
      </div>
    </>
  );

  const renderRow = (p: CustomPreset) => (
    <>
      {rows.renamingId === p.id ? (
        <input
          autoFocus
          className="jo-rename"
          aria-label={t('tools.joy.presetName')}
          value={rows.renameValue}
          onChange={(e) => dispatch({ type: 'editName', value: e.target.value })}
          onBlur={commitRename}
          onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); }}
        />
      ) : (
        <button type="button" aria-pressed={layout === p.id} title={p.name} className="jo-preset-name truncate" onClick={() => onLayoutChange(p.id)}>
          {p.name}
        </button>
      )}
      <div className="jo-inline jo-inline--tight">
        <button type="button" className="jo-small-btn" aria-label={t('tools.joy.editNamed', { name: p.name })} onClick={() => onEditPreset(p.id)}>
          {t('tools.joy.edit')}
        </button>
        <button
          type="button"
          className="jo-small-btn"
          aria-label={t('tools.joy.renameNamed', { name: p.name })}
          onClick={() => dispatch({ type: 'startRename', id: p.id, name: p.name })}
        >
          {t('tools.joy.rename')}
        </button>
        <button
          type="button"
          className="jo-small-btn jo-small-btn--danger"
          aria-label={t('tools.joy.deleteNamed', { name: p.name })}
          onClick={() => dispatch({ type: 'armDelete', id: p.id })}
        >
          {t('common.delete')}
        </button>
      </div>
    </>
  );

  return (
    <div>
      <div className="jo-spread jo-spread--spaced">
        <div className="jo-section-title">{t('tools.joy.presets')}</div>
        <button type="button" className="jo-small-btn" onClick={onCreatePreset}>{t('tools.joy.newPreset')}</button>
      </div>
      <div className="jo-stack jo-stack--6">
        {(['classic', 'driving'] as const).map((id) => (
          <div key={id} className={rowClass(layout === id)}>
            <button type="button" className="jo-preset-name" aria-pressed={layout === id} onClick={() => onLayoutChange(id)}>
              {builtinLayoutName(id)}
            </button>
          </div>
        ))}
        {customPresets.map((p) => (
          <div key={p.id} className={rowClass(layout === p.id)}>
            {rows.confirmDeleteId === p.id ? renderConfirm(p) : renderRow(p)}
          </div>
        ))}
      </div>
    </div>
  );
};
