// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CommandsTab from './CommandsTab';
import Toaster from './shared/Toaster';
import { useLocalSettings } from '../hooks/useLocalSettings';
import { fakeLink } from '../test/fakeLink';
import { dismissToast, getToasts } from '../utils/toast';

afterEach(() => getToasts().forEach((i) => dismissToast(i.id)));

const nameBox = () => screen.getByRole('textbox', { name: 'Name' });
const commandBox = () => screen.getByRole('textbox', { name: 'Command or file path' });
const addButton = () => screen.getByRole('button', { name: 'Add command' });

describe('CommandsTab', () => {
  it('shows an empty state and lists commands with a remove button each', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    const { rerender } = render(<CommandsTab commands={{}} onAddCommand={vi.fn()} onRemoveCommand={onRemove} />);
    expect(screen.getByText('No commands yet')).toBeInTheDocument();
    rerender(
      <CommandsTab commands={{ mute: { name: 'Mute', command: 'nircmd mute' } }} onAddCommand={vi.fn()} onRemoveCommand={onRemove} />,
    );
    expect(screen.getByText('nircmd mute')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Mute' }));
    expect(onRemove).toHaveBeenCalledWith('mute');
  });

  it('enables Add only with both fields, makes a unique key from the name and clears the form once saved', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn().mockResolvedValue(true);
    render(
      <CommandsTab
        commands={{ open_browser: { name: 'x', command: 'y' }, open_browser_2: { name: 'x', command: 'y' } }}
        onAddCommand={onAdd}
        onRemoveCommand={vi.fn()}
      />,
    );
    expect(addButton()).toBeDisabled();
    await user.type(nameBox(), '  Open Browser! ');
    expect(addButton()).toBeDisabled();
    await user.type(commandBox(), 'start https://example.org');
    await user.click(addButton());
    expect(onAdd).toHaveBeenCalledWith('open_browser_3', 'Open Browser!', 'start https://example.org');
    await waitFor(() => expect(nameBox()).toHaveValue(''));
    expect(commandBox()).toHaveValue('');
  });

  it('adds with Enter in the command box and falls back to "cmd" for a name with no letters', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn().mockResolvedValue(true);
    render(<CommandsTab commands={{}} onAddCommand={onAdd} onRemoveCommand={vi.fn()} />);
    await user.type(nameBox(), '!!!');
    await user.type(commandBox(), 'calc{Enter}');
    expect(onAdd).toHaveBeenCalledWith('cmd', '!!!', 'calc');
  });

  it('fills the path and a friendly name from the file picker', async () => {
    const user = userEvent.setup();
    fakeLink.mock('pickCommandFile').mockResolvedValue('C:\\Tools\\open_my-app.exe');
    render(<CommandsTab commands={{}} onAddCommand={vi.fn()} onRemoveCommand={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(commandBox()).toHaveValue('C:\\Tools\\open_my-app.exe'));
    expect(nameBox()).toHaveValue('Open My App');
  });

  it('keeps a typed name when browsing and does nothing when the picker is cancelled', async () => {
    const user = userEvent.setup();
    fakeLink.mock('pickCommandFile').mockResolvedValueOnce(null).mockResolvedValueOnce('/usr/bin/top');
    render(<CommandsTab commands={{}} onAddCommand={vi.fn()} onRemoveCommand={vi.fn()} />);
    await user.type(nameBox(), 'Monitor');
    await user.click(screen.getByRole('button', { name: 'Browse…' }));
    expect(commandBox()).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(commandBox()).toHaveValue('/usr/bin/top'));
    expect(nameBox()).toHaveValue('Monitor');
  });

  it('keeps the form and says why when saving the command fails outright', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn().mockRejectedValue(new Error('bridge down'));
    render(<CommandsTab commands={{}} onAddCommand={onAdd} onRemoveCommand={vi.fn()} />);
    await user.type(nameBox(), 'Mute');
    await user.type(commandBox(), 'nircmd mute');
    await user.click(addButton());
    await waitFor(() => expect(getToasts().map((i) => i.message)).toEqual(['Could not add the command: bridge down']));
    expect(nameBox()).toHaveValue('Mute');
    expect(commandBox()).toHaveValue('nircmd mute');
  });

  it('reports a picker failure', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fakeLink.mock('pickCommandFile').mockRejectedValue(new Error('no dialog'));
    render(<CommandsTab commands={{}} onAddCommand={vi.fn()} onRemoveCommand={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(getToasts().map((i) => i.message)).toEqual(['Could not open the file picker: no dialog']));
  });
});

// Stable, as App.tsx makes addLog with useCallback: the hook reloads whenever addLog changes.
const noop = () => {};

/** The tab wired to the real settings hook, as App.tsx does. */
function WiredCommands() {
  const settings = useLocalSettings(noop, noop);
  return (
    <>
      <CommandsTab commands={settings.commands} onAddCommand={settings.handleAddCommand} onRemoveCommand={settings.handleRemoveCommand} />
      <Toaster />
    </>
  );
}

describe('CommandsTab with the settings hook', () => {
  it('shows a toast and keeps the form when the PC refuses to save the command', async () => {
    const user = userEvent.setup();
    fakeLink.mock('setCommand').mockRejectedValue('declined on the PC');
    render(<WiredCommands />);
    await user.type(nameBox(), 'Lock');
    await user.type(commandBox(), 'rundll32 lock');
    await user.click(addButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('The command was not saved: declined on the PC');
    expect(nameBox()).toHaveValue('Lock');
    expect(commandBox()).toHaveValue('rundll32 lock');
  });

  it('lists the saved command from the PC answer and removes it again', async () => {
    const user = userEvent.setup();
    fakeLink.mock('setCommand').mockResolvedValue({ lock: { name: 'Lock', command: 'rundll32 lock' } });
    fakeLink.mock('removeCommand').mockResolvedValue({});
    render(<WiredCommands />);
    await user.type(nameBox(), 'Lock');
    await user.type(commandBox(), 'rundll32 lock');
    await user.click(addButton());
    expect(await screen.findByText('rundll32 lock')).toBeInTheDocument();
    expect(nameBox()).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Remove Lock' }));
    expect(await screen.findByText('No commands yet')).toBeInTheDocument();
    expect(fakeLink.mock('removeCommand')).toHaveBeenCalledWith('lock');
  });
});
