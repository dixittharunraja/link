import React from 'react';
import type { PeerDevice, CommandEntry } from '../../types/peer';
import { t } from '../../i18n';
import '../../i18n/en/control';
import { groupPlugins, type PluginDescriptor } from './plugins';
import { PluginIcon } from './PluginIcon';
import type { PluginContext } from './types';

interface ActionSectionsProps {
  deviceId: string;
  device: PeerDevice;
  plugins: PluginDescriptor[];
  ctx: PluginContext;
  // Empty when the peer does not allow running commands.
  peerCommands: Record<string, CommandEntry>;
  isLocalMobile: boolean;
  onRunCommand: (key: string) => void;
}

/** The device's actions, grouped by purpose (Quick, Tools), then its custom commands. */
export const ActionSections: React.FC<ActionSectionsProps> = ({ deviceId, device, plugins, ctx, peerCommands, isLocalMobile, onRunCommand }) => {
  const buttonClass = isLocalMobile ? 'dc-action' : 'dc-action dc-action--flow';
  const commands = Object.keys(peerCommands).sort((a, b) => peerCommands[a].name.localeCompare(peerCommands[b].name));

  const renderPlugin = (plugin: PluginDescriptor) => {
    const active = plugin.isActive?.(device);
    const busy = plugin.isBusy?.(device, ctx);
    const disabled = busy || plugin.isDisabled?.(device, ctx);
    return (
      <button
        key={plugin.id}
        type="button"
        aria-pressed={plugin.isActive ? !!active : undefined}
        className={`${buttonClass}${active ? ' plugin-toggle-on' : ''}${busy ? ' testing-pulse' : ''}`}
        disabled={disabled}
        onClick={() => plugin.onClick(deviceId, ctx, device)}
      >
        <PluginIcon id={plugin.id} />
        <span className="dc-action-label">{plugin.title(device)}</span>
      </button>
    );
  };
  const renderCommand = (key: string) => (
    <button key={key} type="button" title={peerCommands[key].name} className={buttonClass} onClick={() => onRunCommand(key)}>
      <PluginIcon id="command" />
      <span className="dc-action-label">{peerCommands[key].name}</span>
    </button>
  );

  // Each group starts on its own row under its label; empty groups are left out.
  const sections = [
    ...groupPlugins(plugins).map((g) => ({ label: g.label, buttons: g.plugins.map(renderPlugin) })),
    { label: t('devices.panel.groupCommands'), buttons: commands.map(renderCommand) },
  ].filter((s) => s.buttons.length > 0);
  if (sections.length === 0) return null;

  return (
    <div className="dc-sections">
      {sections.map((section) => (
        <div key={section.label} role="group" aria-label={section.label}>
          <h3 className="dc-section-title">{section.label}</h3>
          {/* A phone gets an even two-column grid. A PC lets buttons take their natural width
              and stretch to fill each row, so labels are never cut and rows end flush. */}
          <div className={`peer-actions ${isLocalMobile ? 'dc-actions-grid' : 'dc-actions-flow'}`}>
            {section.buttons}
          </div>
        </div>
      ))}
    </div>
  );
};
