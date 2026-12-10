// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import JoystickTab from './JoystickTab';
import { JOYSTICK_PORT } from '../utils/ports';
import { toast } from '../utils/toast';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));

// The gamepad surface itself is tested on its own; here it only has to report closing and disconnects.
vi.mock('./JoystickOverlay', () => ({
  default: ({ host, onClose, onDisconnected }: { host: string; onClose: () => void; onDisconnected: (reason: string) => void }) => (
    <div role="application" aria-label={`Gamepad for ${host}`}>
      <button type="button" onClick={onClose}>Exit pad</button>
      <button type="button" onClick={() => onDisconnected('kicked')}>Kicked</button>
      <button type="button" onClick={() => onDisconnected('host_error')}>Host error</button>
      <button type="button" onClick={() => onDisconnected('timeout')}>Timeout</button>
      <button type="button" onClick={() => onDisconnected('blocked')}>Blocked</button>
      <button type="button" onClick={() => onDisconnected('other')}>Other</button>
    </div>
  ),
}));

const identity = { deviceId: 'me', deviceName: 'Pad Phone', ipAddress: '192.168.1.30' };

function missingDriver() {
  fakeLink.mock('checkJoystickDriver').mockResolvedValue({ driverStatus: 'missing' });
  fakeLink.mock('getJoystickStatus').mockResolvedValue({ driverStatus: 'missing', connectedControllers: [] });
}

describe('JoystickTab on a computer', () => {
  it('shows the host QR code, the driver state and an empty controller list', async () => {
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    expect(await screen.findByRole('img', { name: 'Joystick host QR code' })).toBeInTheDocument();
    expect(fakeLink.mock('openGuestQr')).toHaveBeenCalledWith(JOYSTICK_PORT);
    expect(screen.getByRole('status')).toHaveTextContent('Connected controllers (0/4)');
    expect(screen.getByText(/Waiting for controllers/)).toBeInTheDocument();
    expect(fakeLink.mock('checkJoystickDriver')).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('warns when the driver is missing and re-checks on Verify', async () => {
    const user = userEvent.setup();
    fakeLink.mock('checkJoystickDriver').mockResolvedValueOnce({ driverStatus: 'missing' });
    fakeLink.mock('getJoystickStatus').mockResolvedValue({ driverStatus: 'missing', connectedControllers: [] });
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Virtual controller driver missing');
    await user.click(within(alert).getByRole('button', { name: 'Download ViGEmBus (free)' }));
    expect(fakeLink.mock('openExternal')).toHaveBeenCalledWith('https://github.com/ViGEm/ViGEmBus/releases');

    fakeLink.mock('checkJoystickDriver').mockResolvedValueOnce({ driverStatus: 'ready' });
    await user.click(within(alert).getByRole('button', { name: 'Verify status' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('says so when the driver download page cannot be opened', async () => {
    const user = userEvent.setup();
    missingDriver();
    fakeLink.mock('openExternal').mockRejectedValueOnce('Refusing to open this URL');
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    const alert = await screen.findByRole('alert');
    await user.click(within(alert).getByRole('button', { name: 'Download ViGEmBus (free)' }));
    expect(await within(alert).findByText(/Could not open the download page \(Refusing to open this URL\)/)).toBeInTheDocument();
    expect(alert).toHaveTextContent('https://github.com/ViGEm/ViGEmBus/releases');
  });

  it('opens the driver page in a new tab where there is no native opener', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fakeLink.remove('openExternal');
    missingDriver();
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Download ViGEmBus (free)' }));
    expect(open).toHaveBeenCalledWith('https://github.com/ViGEm/ViGEmBus/releases', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });

  it('shows a failed kick, block or guest answer instead of dropping it', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getJoystickStatus').mockResolvedValue({
      driverStatus: 'ready',
      connectedControllers: [{ ip: '10.0.0.2', name: 'Alice', padIndex: 0 } as never],
    });
    fakeLink.mock('kickJoystickController').mockRejectedValueOnce('gone');
    fakeLink.mock('blockJoystickController').mockRejectedValueOnce('denied');
    fakeLink.mock('acceptJoystickGuest').mockRejectedValueOnce('expired');
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect Pad 1 — Alice' }));
    await user.click(screen.getByRole('button', { name: 'Block Pad 1 — Alice' }));
    act(() => fakeLink.emit('onJoystickGuestPinPending', 'j1', '1212', '10.0.0.3', 'Bob'));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(3));
    expect(toastError).toHaveBeenCalledWith('Could not disconnect the controller: gone');
    expect(toastError).toHaveBeenCalledWith('Could not block the controller: denied');
    expect(toastError).toHaveBeenCalledWith('Could not answer the controller request: expired');
    toastError.mockRestore();
  });

  it('follows driver status events', async () => {
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    await screen.findByRole('status');
    act(() => fakeLink.emit('onJoystickDriverStatus', 'error', 'boom'));
    expect(screen.getByRole('alert')).toHaveTextContent('Virtual controller driver missing');
    act(() => fakeLink.emit('onJoystickDriverStatus', 'ready', null));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lists connected controllers and kicks or blocks one', async () => {
    const user = userEvent.setup();
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    await screen.findByRole('status');
    fakeLink.mock('getJoystickStatus').mockResolvedValue({
      driverStatus: 'ready',
      connectedControllers: [{ ip: '10.0.0.2', name: 'Alice', padIndex: 0 } as never],
    });
    act(() => fakeLink.emit('onJoystickRosterChanged'));
    expect(await screen.findByText('Pad 1 — Alice')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Connected controllers (1/4)');

    await user.click(screen.getByRole('button', { name: 'Disconnect Pad 1 — Alice' }));
    expect(fakeLink.mock('kickJoystickController')).toHaveBeenCalledWith('10.0.0.2');
    await user.click(screen.getByRole('button', { name: 'Block Pad 1 — Alice' }));
    expect(fakeLink.mock('blockJoystickController')).toHaveBeenCalledWith('10.0.0.2', 'Alice');
  });

  it('asks before letting a controller in', async () => {
    const user = userEvent.setup();
    render(<JoystickTab localIdentity={identity} isMobile={false} />);
    await screen.findByRole('status');
    act(() => {
      fakeLink.emit('onJoystickGuestPinPending', 'j1', '1212', '10.0.0.3', 'Bob');
      fakeLink.emit('onJoystickGuestPinPending', 'j2', '3434', '10.0.0.4', 'Cy');
      fakeLink.emit('onJoystickGuestPinPending', 'j3', '5656', '10.0.0.5', 'Di');
    });
    expect(screen.getAllByText('Joystick Request')).toHaveLength(3);
    await user.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('acceptJoystickGuest')).toHaveBeenCalledWith('j1');
    expect(fakeLink.mock('rejectJoystickGuest')).toHaveBeenCalledWith('j2');
    expect(fakeLink.mock('blockJoystickGuest')).toHaveBeenCalledWith('j3');
    expect(screen.queryByText('Joystick Request')).not.toBeInTheDocument();
  });
});

describe('JoystickTab on a phone', () => {
  // A phone does not report joystickHost (the core's capability report).
  beforeEach(() => fakeLink.unsupport('joystickHost'));

  async function connect(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByPlaceholderText(/Computer IP address/), '192.168.1.5');
    await user.click(screen.getByRole('button', { name: 'Connect gamepad' }));
  }

  it('does not host: no QR code, no driver check', () => {
    render(<JoystickTab localIdentity={identity} isMobile />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(fakeLink.mock('checkJoystickDriver')).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Connect gamepad' })).toBeDisabled();
  });

  it('says hello to the host, shows the PIN, then opens the gamepad', async () => {
    const user = userEvent.setup();
    render(<JoystickTab localIdentity={identity} isMobile />);
    await connect(user);
    expect(fakeLink.mock('sendJoystickHello')).toHaveBeenCalledWith('192.168.1.5', 'Pad Phone');
    act(() => fakeLink.emit('onJoystickPinRequired', '8080'));
    expect(within(screen.getByRole('dialog', { name: 'Connecting…' })).getByText('8080')).toBeInTheDocument();

    act(() => fakeLink.emit('onJoystickHelloAck', true, 0, null));
    expect(screen.getByRole('application', { name: 'Gamepad for 192.168.1.5' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Exit pad' }));
    expect(fakeLink.mock('sendJoystickBye')).toHaveBeenCalledWith('192.168.1.5');
    expect(screen.getByRole('button', { name: 'Connect gamepad' })).toBeInTheDocument();
  });

  it.each([
    ['slots_full', 'That host already has 4 controllers connected.'],
    ['driver_missing', "That host doesn't have the Joystick driver installed."],
    ['blocked', 'Rejected by host'],
    ['kicked', 'Removed by host'],
    [null, 'Failed to connect — try again.'],
  ])('explains a refused hello (%s)', async (error, message) => {
    const user = userEvent.setup();
    render(<JoystickTab localIdentity={identity} isMobile />);
    await connect(user);
    act(() => fakeLink.emit('onJoystickHelloAck', false, null, error));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('application')).not.toBeInTheDocument();
  });

  it.each([
    ['Kicked', 'Removed by host'],
    ['Blocked', 'Rejected by host'],
    ['Host error', "The host's controller driver stopped working."],
    ['Timeout', 'Lost connection to the host.'],
    ['Other', 'Disconnected from the host.'],
  ])('returns to the form when the pad is disconnected (%s)', async (button, message) => {
    const user = userEvent.setup();
    render(<JoystickTab localIdentity={identity} isMobile />);
    await connect(user);
    act(() => fakeLink.emit('onJoystickHelloAck', true, 1, null));
    await user.click(screen.getByRole('button', { name: button }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  });

  it('leaves the connecting card with the reason when the hello cannot be sent', async () => {
    const user = userEvent.setup();
    fakeLink.mock('sendJoystickHello').mockRejectedValueOnce('network unreachable');
    render(<JoystickTab localIdentity={identity} isMobile />);
    await connect(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the host: network unreachable');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancelling while connecting says goodbye', async () => {
    const user = userEvent.setup();
    render(<JoystickTab localIdentity={identity} isMobile />);
    await user.type(screen.getByPlaceholderText(/Computer IP address/), '192.168.1.6{Enter}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('sendJoystickBye')).toHaveBeenCalledWith('192.168.1.6');
  });
});
