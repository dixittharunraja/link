import React, { useState } from 'react';
import { Terminal } from 'lucide-react';
import { IS_ANDROID } from '../utils/platform';
import EmptyState from './shared/EmptyState';
import { t } from '../i18n';
import '../i18n/en/commands';
import { toast } from '../utils/toast';
import { errorMessage } from '../utils/errors';
import { link } from '../bridge/link';
import './tabs/commands.css';

interface CommandEntry {
  name: string;
  command: string;
}

interface CommandsTabProps {
  commands: Record<string, CommandEntry>;
  /** Resolves false when the save was refused (declined on the PC); the form then keeps what was typed. */
  onAddCommand: (key: string, name: string, command: string) => Promise<boolean>;
  onRemoveCommand: (key: string) => void;
}

const generateSlugKey = (name: string, existingKeys: string[]): string => {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const prefix = base || 'cmd';
  if (!existingKeys.includes(prefix)) {
    return prefix;
  }
  let counter = 2;
  while (existingKeys.includes(`${prefix}_${counter}`)) {
    counter++;
  }
  return `${prefix}_${counter}`;
};

const CommandsTab: React.FC<CommandsTabProps> = ({
  commands,
  onAddCommand,
  onRemoveCommand,
}) => {
  const [cmdName, setCmdName] = useState('');
  const [cmdCommand, setCmdCommand] = useState('');

  const keys = Object.keys(commands);

  const handleBrowse = async () => {
    try {
      const selectedPath = await link.pickCommandFile();
      if (!selectedPath) return;

      setCmdCommand(selectedPath);

      // Auto-suggest friendly name from file basename if name is empty
      if (!cmdName.trim()) {
        const rawName = selectedPath.split(/[\\/]/).pop() || '';
        const cleanName = rawName.replace(/\.[^/.]+$/, ''); // remove extension
        if (cleanName) {
          // Format e.g. "open_browser" -> "Open Browser"
          const formatted = cleanName
            .replace(/[_-]+/g, ' ')
            .replace(/\b\w/g, (c) => c.toUpperCase());
          setCmdName(formatted);
        }
      }
    } catch (err) {
      console.error('Failed to pick file:', err);
      toast.error(t('commands.pickFailed', { reason: errorMessage(err) }));
    }
  };

  const handleAdd = () => {
    const name = cmdName.trim();
    const command = cmdCommand.trim();
    if (!name || !command) return;

    // Auto-generate key from name (e.g. "open_photoshop")
    const key = generateSlugKey(name, keys);

    onAddCommand(key, name, command).then(
      (saved) => {
        if (!saved) return;
        setCmdName('');
        setCmdCommand('');
      },
      // A refusal normally resolves false; a rejection (the bridge failed) keeps the form too, and says why.
      (err: unknown) => toast.error(t('commands.addFailed', { reason: errorMessage(err) })),
    );
  };

  const isDesktop = !IS_ANDROID;

  return (
    <div id="tab-commands" className="tab-content active">
      <div className="card">
        <h2 className="card-title">{t('commands.listTitle')}</h2>
        <div id="commands-list">
          {keys.length === 0 ? (
            <EmptyState icon={Terminal} title={t('commands.emptyTitle')} hint={t('commands.emptyHint')} />
          ) : (
            keys.map((key) => {
              const entry = commands[key];
              return (
                <div key={key} className="peer-row tab-cmd-row">
                  <div className="tab-cmd-text">
                    <span className="truncate tab-cmd-name" title={entry.name}>
                      {entry.name}
                    </span>
                    <span className="tab-cmd-command" title={entry.command}>
                      {entry.command}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="tab-cmd-remove"
                    onClick={() => onRemoveCommand(key)}
                    aria-label={t('commands.removeNamed', { name: entry.name })}
                  >
                    {t('commands.remove')}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">{t('commands.addTitle')}</h2>
        <div className="flex-row tab-cmd-form">
          <input
            id="cmdName"
            type="text"
            className="tab-cmd-name-input"
            placeholder={t('commands.namePlaceholder')}
            aria-label={t('commands.nameLabel')}
            value={cmdName}
            onChange={(e) => setCmdName(e.target.value)}
          />
          <div className="tab-cmd-command-group">
            <input
              id="cmdCommand"
              type="text"
              className="tab-cmd-command-input"
              placeholder={t('commands.commandPlaceholder')}
              aria-label={t('commands.commandLabel')}
              value={cmdCommand}
              onChange={(e) => setCmdCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAdd();
              }}
            />
            {isDesktop && (
              <button
                type="button"
                className="tab-cmd-browse"
                onClick={handleBrowse}
                title={t('commands.browseTitle')}
              >
                {t('commands.browse')}
              </button>
            )}
          </div>
          <button
            id="addCommandBtn"
            type="button"
            className="tab-cmd-add"
            onClick={handleAdd}
            disabled={!cmdName.trim() || !cmdCommand.trim()}
          >
            {t('commands.add')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CommandsTab;
