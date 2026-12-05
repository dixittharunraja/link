import type { Catalog } from '.';
import { registerMessages } from '../messages';

// Strings for the shell commands tab.
export const commands = {
  'commands.listTitle': 'Configured commands and apps',
  'commands.emptyTitle': 'No commands yet',
  'commands.emptyHint':
    'Add a command or an app below. Your paired phone can then run it on this PC from the device panel.',
  'commands.remove': 'Remove',
  'commands.removeNamed': 'Remove {name}',
  'commands.addTitle': 'Add a command or application',
  'commands.nameLabel': 'Name',
  'commands.namePlaceholder': 'Name (for example: Mute volume)',
  'commands.commandLabel': 'Command or file path',
  'commands.commandPlaceholder': 'Command or file path (for example: C:\\Tools\\app.exe)',
  'commands.browse': 'Browse…',
  'commands.browseTitle': 'Browse for an application or file',
  'commands.add': 'Add command',
  'commands.pickFailed': 'Could not open the file picker: {reason}',
  'commands.addFailed': 'Could not add the command: {reason}',
} satisfies Catalog;

registerMessages(commands);
