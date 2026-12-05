// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ModalDialog from './ModalDialog';
import { DeleteConfirmDialog } from './DialogCard';
import { handleHardwareBack } from '../utils/backNav';

describe('ModalDialog', () => {
  it('is an accessible modal named by its title', () => {
    render(<ModalDialog title="Unpair device?" message="It will need pairing again." onConfirm={() => {}} onCancel={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Unpair device?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('It will need pairing again.')).toBeInTheDocument();
  });

  it('confirms and cancels with its buttons and custom labels', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ModalDialog type="confirm" title="Remove?" confirmLabel="Remove" cancelLabel="Keep" onConfirm={onConfirm} onCancel={onCancel} />);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape, Android back and a backdrop click, but not a click inside the card', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<ModalDialog title="Info" message="Body text" onCancel={onCancel} />);

    await user.click(screen.getByText('Body text'));
    expect(onCancel).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);

    expect(handleHardwareBack()).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole('dialog'));
    expect(onCancel).toHaveBeenCalledTimes(3);
  });

  it('offers only the actions it was given', () => {
    render(<ModalDialog type="pin" title="Pairing" pin="4821" onCancel={() => {}} />);
    expect(screen.getByText('4821')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('shows speed test results', () => {
    render(
      <ModalDialog
        type="speed-test"
        title="Speed test"
        speedTestResults={{ latencyMs: 4, uploadSpeedMbps: 120, downloadSpeedMbps: 340 }}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByText('Latency').nextElementSibling).toHaveTextContent('4 ms');
    expect(screen.getByText('Download').nextElementSibling).toHaveTextContent('340 Mbps');
    expect(screen.getByRole('group', { name: 'Speed test results' })).toBeInTheDocument();
  });

  it('a destructive dialog still confirms with its own label', async () => {
    const onConfirm = vi.fn();
    render(<ModalDialog type="confirm" title="Forget device?" confirmLabel="Forget" isDestructive onConfirm={onConfirm} onCancel={() => {}} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Forget' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('stops listening for Escape once closed', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const { unmount } = render(<ModalDialog title="Info" onCancel={onCancel} />);
    unmount();
    await user.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
    expect(handleHardwareBack()).toBe(false);
  });
});

describe('DeleteConfirmDialog', () => {
  it('keeps Delete disabled until the word is typed, then deletes', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<DeleteConfirmDialog names={['a.txt', 'photos']} includesFolders onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.getByText('Delete 2 items permanently?')).toBeInTheDocument();
    expect(screen.getByText(/Folders are deleted with everything inside them/)).toBeInTheDocument();

    const del = screen.getByRole('button', { name: 'Delete' });
    expect(del).toBeDisabled();
    const input = screen.getByRole('textbox');
    await user.type(input, 'delet{Enter}');
    expect(onConfirm).not.toHaveBeenCalled();
    await user.type(input, 'E {Enter}');
    expect(del).toBeEnabled();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('lists at most five names and counts the rest', () => {
    const names = ['1', '2', '3', '4', '5', '6', '7'];
    render(<DeleteConfirmDialog names={names} includesFolders={false} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByText('and 2 more')).toBeInTheDocument();
    expect(screen.queryByText(/Folders are deleted/)).not.toBeInTheDocument();
  });
});
