// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import ToolsTab from './ToolsTab';
import type { PeerDevice } from '../types/peer';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));

const identity = { deviceId: 'me', deviceName: 'Desk', ipAddress: '192.168.1.80', ipAddresses: ['192.168.1.80'] };
const peers = new Map<string, PeerDevice>();

type Props = Partial<React.ComponentProps<typeof ToolsTab>>;
function renderTools(props: Props = {}) {
  const onOpenWalkieTalkie = vi.fn();
  const utils = render(
    <ToolsTab peers={peers} localIdentity={identity} isMobile={false} walkieTalkieActive={false} onOpenWalkieTalkie={onOpenWalkieTalkie} {...props} />,
  );
  return { ...utils, onOpenWalkieTalkie };
}

describe('ToolsTab', () => {
  it('lists every tool as a button described by its blurb', () => {
    renderTools();
    const list = screen.getByRole('list', { name: 'Tools' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(9);
    const audio = screen.getByRole('button', { name: 'Audio Sink' });
    expect(audio).toHaveAccessibleDescription(/Stream audio from any device/);
  });

  it('marks tools with a live session as active', async () => {
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ hosting: true });
    fakeLink.mock('getRemoteMicStatus').mockResolvedValue({ streaming: true });
    fakeLink.mock('getPortalStatus').mockResolvedValue({ webMode: true });
    fakeLink.mock('getJoystickStatus').mockResolvedValue({ connectedControllers: [{ ip: '1', name: 'A', padIndex: 0 } as never] });
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '2', name: 'P', mode: 'presenter' } as never],
      pairedSessions: [{ deviceId: 'd', name: 'T', mode: 'touchpad' } as never],
    });
    renderTools({ walkieTalkieActive: true });
    for (const name of ['Audio Sink', 'Remote Mic', 'File Transfer', 'Joystick', 'Presenter', 'Remote Input', 'Walkie Talkie']) {
      expect(await screen.findByRole('button', { name: `${name} (active)` })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Remote Control' })).toBeInTheDocument();
  });

  it('marks the viewer being used as Remote Control or Extend Screen', () => {
    const { rerender } = renderTools({ remoteControlViewing: true });
    expect(screen.getByRole('button', { name: 'Remote Control (active)' })).toBeInTheDocument();
    rerender(
      <ToolsTab peers={peers} localIdentity={identity} isMobile={false} walkieTalkieActive={false} onOpenWalkieTalkie={() => {}} remoteControlViewing extendScreenViewing />,
    );
    expect(screen.getByRole('button', { name: 'Extend Screen (active)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remote Control' })).toBeInTheDocument();
  });

  it('ignores a status query that fails', async () => {
    fakeLink.mock('getAudioSinkStatus').mockRejectedValue(new Error('x'));
    fakeLink.mock('getInputGuestStatus').mockRejectedValue(new Error('x'));
    renderTools();
    await waitFor(() => expect(fakeLink.mock('getJoystickStatus')).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Audio Sink' })).toBeInTheDocument();
  });

  it('opens Walkie Talkie through the app instead of a modal', async () => {
    const user = userEvent.setup();
    const { onOpenWalkieTalkie } = renderTools();
    await user.click(screen.getByRole('button', { name: 'Walkie Talkie' }));
    expect(onOpenWalkieTalkie).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['Audio Sink', 'Start Session'],
    ['Remote Mic', 'Connect'],
    ['File Transfer', 'Connect'],
    ['Joystick', null],
    ['Presenter', null],
    ['Remote Input', null],
    ['Remote Control', 'Connect'],
    ['Extend Screen', 'Connect'],
  ])('opens %s in a dialog named after it, and closes it again', async (tool, button) => {
    const user = userEvent.setup();
    renderTools();
    await user.click(screen.getByRole('button', { name: tool }));
    const dialog = await screen.findByRole('dialog', { name: tool });
    if (button) expect(await within(dialog).findByRole('button', { name: button })).toBeInTheDocument();
    else expect(await within(dialog).findByRole('img')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: tool })).not.toBeInTheDocument();
  });

  it('closes the open tool with Escape', async () => {
    const user = userEvent.setup();
    renderTools();
    await user.click(screen.getByRole('button', { name: 'Remote Control' }));
    await screen.findByRole('dialog', { name: 'Remote Control' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Remote Control' })).not.toBeInTheDocument();
  });

  it('opens File Transfer with files shared in from another app', async () => {
    const handled = vi.fn();
    renderTools({ isMobile: true, sharedFiles: ['content://x/a.jpg'], onSharedFilesHandled: handled });
    expect(await screen.findByRole('dialog', { name: 'File Transfer' })).toBeInTheDocument();
    await waitFor(() => expect(handled).toHaveBeenCalled());
  });

  it('closes the dialog and hands over when a tool session is admitted', async () => {
    const user = userEvent.setup();
    const onShowPresenter = vi.fn();
    const onShowTouchpad = vi.fn();
    const onShowRemoteControl = vi.fn();
    const onShowExtendScreenGuest = vi.fn();
    renderTools({ isMobile: true, onShowPresenter, onShowTouchpad, onShowRemoteControl, onShowExtendScreenGuest });

    await user.click(screen.getByRole('button', { name: 'Presenter' }));
    await screen.findByRole('dialog', { name: 'Presenter' });
    act(() => fakeLink.emit('onInputGuestAdmitted', 'presenter', '10.0.0.1', 'desktop'));
    expect(onShowPresenter).toHaveBeenCalledWith('10.0.0.1', 'desktop');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remote Input' }));
    await screen.findByRole('dialog', { name: 'Remote Input' });
    act(() => fakeLink.emit('onInputGuestAdmitted', 'touchpad', '10.0.0.2'));
    expect(onShowTouchpad).toHaveBeenCalledWith('10.0.0.2');

    await user.click(screen.getByRole('button', { name: 'Remote Control' }));
    await screen.findByRole('dialog', { name: 'Remote Control' });
    act(() => fakeLink.emit('onInputGuestAdmitted', 'remotecontrol', undefined, 'desktop'));
    expect(onShowRemoteControl).toHaveBeenCalledWith('desktop');

    await user.click(screen.getByRole('button', { name: 'Extend Screen' }));
    await screen.findByRole('dialog', { name: 'Extend Screen' });
    act(() => fakeLink.emit('onInputGuestAdmitted', 'extendscreen', undefined, 'desktop'));
    expect(onShowExtendScreenGuest).toHaveBeenCalledWith('desktop');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
