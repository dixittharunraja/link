// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import PresenterTab from './PresenterTab';
import RemoteInputTab from './RemoteInputTab';
import RemoteControlGuestTab from './RemoteControlGuestTab';
import ExtendScreenTab from './ExtendScreenTab';
import { INPUT_GUEST_PORT } from '../utils/ports';
import { getToasts } from '../utils/toast';

// The QR encoder needs a canvas jsdom does not have; the tabs only need some data URL back.
vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));

// The four input-guest tools (Presenter, Remote Input, Remote Control, Extend Screen) share one host/guest
// protocol on the input guest port: a host shows a QR code and admits guests by PIN; a guest joins by address.
const identity = { deviceId: 'me', deviceName: 'My Phone', ipAddress: '192.168.1.20', ipAddresses: ['192.168.1.20'] };

describe('PresenterTab', () => {
  it('hosts on a computer: shows the QR code and waits for a phone', async () => {
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    expect(await screen.findByRole('img', { name: 'Presenter host QR code' })).toHaveAttribute('src', 'data:image/png;base64,QR');
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for a phone/);
    expect(fakeLink.mock('openGuestQr')).toHaveBeenCalledWith(INPUT_GUEST_PORT);
    // Only a phone starts the host itself; the PC's runs all the time.
    expect(fakeLink.mock('startInputGuestHost')).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });

  it('shows the admitted presenter and kicks a guest joined by address', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '10.0.0.5', name: 'Guest Phone', mode: 'presenter' } as never],
    });
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    expect(await screen.findByText('Guest Phone')).toBeInTheDocument();
    expect(screen.getByText('Controlling the presentation')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Disconnect Guest Phone' }));
    expect(fakeLink.mock('kickInputGuest')).toHaveBeenCalledWith('10.0.0.5');
  });

  it('blocks a paired presenter by device id and stops its pointer', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      pairedSessions: [{ deviceId: 'dev-1', name: 'Paired Phone', mode: 'presenter' } as never],
    });
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Block Paired Phone' }));
    await waitFor(() => expect(fakeLink.mock('sendSpecialKey')).toHaveBeenCalledWith('dev-1', 14));
    expect(fakeLink.mock('blockDevice')).toHaveBeenCalledWith('dev-1', 'Paired Phone', 'device');
    expect(fakeLink.mock('sendPresenterStop')).toHaveBeenCalledWith('dev-1');
  });

  it('kicks a paired presenter: mutes it, stops the pointer and sends Escape', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      pairedSessions: [{ deviceId: 'dev-1', name: 'Paired Phone', mode: 'presenter' } as never],
    });
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect Paired Phone' }));
    await waitFor(() => expect(fakeLink.mock('sendSpecialKey')).toHaveBeenCalledWith('dev-1', 14));
    expect(fakeLink.mock('kickInputGuest')).toHaveBeenCalledWith('dev-1');
    expect(fakeLink.mock('sendPresenterStop')).toHaveBeenCalledWith('dev-1');
  });

  it('asks the host to approve a presenter PIN request and accepts it', async () => {
    const user = userEvent.setup();
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    // A request for another tool's mode is not this tab's to show.
    act(() => fakeLink.emit('onInputGuestPinPending', 'c0', '1111', '10.0.0.9', 'Other', 'touchpad'));
    expect(screen.queryByText('1111')).not.toBeInTheDocument();

    act(() => fakeLink.emit('onInputGuestPinPending', 'c1', '4321', '::ffff:10.0.0.7', 'Visitor', 'presenter'));
    expect(screen.getByText('Presenter Request')).toBeInTheDocument();
    expect(screen.getByText('4321')).toBeInTheDocument();
    expect(screen.getByText(/Visitor wants to connect as Presenter \(10\.0\.0\.7\)/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(fakeLink.mock('acceptInputGuest')).toHaveBeenCalledWith('c1');
    expect(screen.queryByText('4321')).not.toBeInTheDocument();
  });

  it('rejects and blocks pending requests', async () => {
    const user = userEvent.setup();
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    act(() => {
      fakeLink.emit('onInputGuestPinPending', 'c1', '1000', '10.0.0.7', 'A', 'presenter');
      fakeLink.emit('onInputGuestPinPending', 'c2', '2000', '10.0.0.8', 'B', 'presenter');
    });
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    expect(fakeLink.mock('rejectInputGuest')).toHaveBeenCalledWith('c1');
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('blockInputGuest')).toHaveBeenCalledWith('c2');
    expect(screen.queryByText('Presenter Request')).not.toBeInTheDocument();
  });

  it('on a phone: joins by address, shows the PIN, then launches the presenter on admission', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<PresenterTab localIdentity={identity} isMobile onLaunchPresenter={onLaunch} />);
    expect(fakeLink.mock('startInputGuestHost')).toHaveBeenCalled();

    const connect = screen.getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();
    await user.type(screen.getByPlaceholderText(/Computer IP address/), ' 192.168.1.50 ');
    await user.click(connect);
    expect(fakeLink.mock('joinInputGuest')).toHaveBeenCalledWith('192.168.1.50', 'My Phone', 'presenter');

    const dialog = screen.getByRole('dialog', { name: 'Connecting…' });
    expect(within(dialog).getByText('Connecting to the presenter host…')).toBeInTheDocument();

    act(() => fakeLink.emit('onInputGuestPinRequired', '7788'));
    expect(within(dialog).getByText('7788')).toBeInTheDocument();

    act(() => fakeLink.emit('onInputGuestAdmitted', 'presenter', '192.168.1.50:7001', 'desktop'));
    expect(onLaunch).toHaveBeenCalledWith('192.168.1.50:7001', 'desktop');
    expect(screen.queryByRole('dialog', { name: 'Connecting…' })).not.toBeInTheDocument();
  });

  it('on a phone: the Enter key connects and a rejection is shown', async () => {
    const user = userEvent.setup();
    render(<PresenterTab localIdentity={identity} isMobile />);
    await user.type(screen.getByPlaceholderText(/Computer IP address/), '10.1.1.1{Enter}');
    expect(fakeLink.mock('joinInputGuest')).toHaveBeenCalledWith('10.1.1.1', 'My Phone', 'presenter');
    act(() => fakeLink.emit('onInputGuestClosed', 'rejected by host'));
    expect(screen.getByRole('alert')).toHaveTextContent('Rejected by host');
    expect(screen.queryByRole('dialog', { name: 'Connecting…' })).not.toBeInTheDocument();

    // A plain disconnect is not an error worth showing; a new error replaces the old one.
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    act(() => fakeLink.emit('onInputGuestError', ''));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to connect');
  });

  it('on a phone: cancelling leaves the session', async () => {
    const user = userEvent.setup();
    render(<PresenterTab localIdentity={identity} isMobile />);
    await user.type(screen.getByPlaceholderText(/Computer IP address/), '10.1.1.1');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Connecting…' })).getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Connecting…' })).not.toBeInTheDocument();
  });

  it('reports a host that fails to start on a phone', async () => {
    fakeLink.mock('startInputGuestHost').mockRejectedValue(new Error('port busy'));
    render(<PresenterTab localIdentity={identity} isMobile />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start the session: port busy');
  });

  it('on a phone: a join that cannot be sent closes the connecting card and says why', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinInputGuest').mockRejectedValue('no route to host');
    render(<PresenterTab localIdentity={identity} isMobile />);
    await user.type(screen.getByPlaceholderText(/Computer IP address/), '10.1.1.1{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not join the session: no route to host');
    expect(screen.queryByRole('dialog', { name: 'Connecting…' })).not.toBeInTheDocument();
  });

  it('says so when accepting a presenter request fails', async () => {
    const user = userEvent.setup();
    fakeLink.mock('acceptInputGuest').mockRejectedValue('request expired');
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    act(() => fakeLink.emit('onInputGuestPinPending', 'c1', '4321', '10.0.0.7', 'Visitor', 'presenter'));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(getToasts().at(-1)?.message).toBe('Could not answer the request: request expired'));
    expect(getToasts().at(-1)?.kind).toBe('error');
  });

  it('says so when disconnecting a guest fails', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '10.0.0.5', name: 'Guest Phone', mode: 'presenter' } as never],
    });
    fakeLink.mock('kickInputGuest').mockRejectedValue('not connected');
    render(<PresenterTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect Guest Phone' }));
    await waitFor(() => expect(getToasts().at(-1)?.message).toBe('Could not stop the session: not connected'));
  });

  it('unsubscribes from every guest event when closed', () => {
    const { unmount } = render(<PresenterTab localIdentity={identity} isMobile={false} />);
    expect(fakeLink.listenerCount('onInputGuestPinPending')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onInputGuestPinPending')).toBe(0);
    expect(fakeLink.listenerCount('onInputGuestAdmitted')).toBe(0);
    expect(fakeLink.mock('closeGuestQr')).toHaveBeenCalledWith(INPUT_GUEST_PORT);
  });
});

describe('RemoteInputTab', () => {
  it('on a computer only waits to be controlled', async () => {
    render(<RemoteInputTab localIdentity={identity} isMobile={false} />);
    expect(await screen.findByRole('img', { name: 'Remote Input host QR code' })).toBeInTheDocument();
    expect(screen.getByText(/use it as a trackpad/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for a phone/);
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });

  it('ends a paired controller with Escape and closes its pen session', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      pairedSessions: [{ deviceId: 'dev-2', name: 'Tablet', mode: 'touchpad' } as never],
    });
    render(<RemoteInputTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect Tablet' }));
    await waitFor(() => expect(fakeLink.mock('sendDigitizerSession')).toHaveBeenCalledWith('dev-2', 'end', 0, 0));
    expect(fakeLink.mock('kickInputGuest')).toHaveBeenCalledWith('dev-2');

    await user.click(screen.getByRole('button', { name: 'Block Tablet' }));
    await waitFor(() => expect(fakeLink.mock('blockDevice')).toHaveBeenCalledWith('dev-2', 'Tablet', 'device'));
  });

  it('blocks a guest by address', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '10.0.0.3', name: 'Guest', mode: 'touchpad' } as never],
    });
    render(<RemoteInputTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Block Guest' }));
    await waitFor(() => expect(fakeLink.mock('kickInputGuest')).toHaveBeenCalledWith('10.0.0.3'));
    expect(fakeLink.mock('blockDevice')).toHaveBeenCalledWith('10.0.0.3', 'Guest', 'ip');
  });

  it('approves a touchpad request', async () => {
    const user = userEvent.setup();
    render(<RemoteInputTab localIdentity={identity} isMobile={false} />);
    act(() => fakeLink.emit('onInputGuestPinPending', 'c9', '5555', '10.0.0.4', 'Phone', 'touchpad'));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(fakeLink.mock('acceptInputGuest')).toHaveBeenCalledWith('c9');
  });

  it('on a phone: controls another device and explains an old target', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<RemoteInputTab localIdentity={identity} isMobile onLaunchTouchpad={onLaunch} />);
    expect(await screen.findByText('Scan with another phone to control this one')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('IP address (e.g. 192.168.1.100)'), '10.0.0.8');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(fakeLink.mock('joinInputGuest')).toHaveBeenCalledWith('10.0.0.8', 'My Phone', 'touchpad');

    act(() => fakeLink.emit('onInputGuestClosed', 'unsupported target'));
    expect(screen.getByRole('alert')).toHaveTextContent('That phone needs a newer Link to be controlled.');

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestPinRequired', '1234'));
    // The admission names no host, so the address that was typed is used.
    act(() => fakeLink.emit('onInputGuestAdmitted', 'touchpad'));
    expect(onLaunch).toHaveBeenCalledWith('10.0.0.8', undefined);
  });

  it('on a phone: cancelling and errors reset the connecting card', async () => {
    const user = userEvent.setup();
    render(<RemoteInputTab localIdentity={identity} isMobile />);
    await user.type(screen.getByPlaceholderText('IP address (e.g. 192.168.1.100)'), '10.0.0.8');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestError', 'timed out'));
    expect(screen.getByRole('alert')).toHaveTextContent('timed out');
  });
});

describe('RemoteControlGuestTab', () => {
  it('hosts and connects from the same screen', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<RemoteControlGuestTab localIdentity={identity} isMobile={false} onLaunchViewer={onLaunch} />);
    expect(await screen.findByRole('img', { name: 'Remote Control Host QR' })).toBeInTheDocument();
    expect(fakeLink.mock('startInputGuestHost')).toHaveBeenCalled();

    await user.type(screen.getByPlaceholderText('Target device IP address'), '10.0.0.12{Enter}');
    expect(fakeLink.mock('joinInputGuest')).toHaveBeenCalledWith('10.0.0.12', 'My Phone', 'remotecontrol');
    expect(screen.getByText('Connecting to the computer…')).toBeInTheDocument();
    act(() => fakeLink.emit('onInputGuestPinRequired', '9999'));
    expect(screen.getByText('9999')).toBeInTheDocument();
    act(() => fakeLink.emit('onInputGuestAdmitted', 'remotecontrol', undefined, 'android'));
    expect(onLaunch).toHaveBeenCalledWith('android');
  });

  it('shows rejections and errors', async () => {
    const user = userEvent.setup();
    render(<RemoteControlGuestTab localIdentity={identity} isMobile={false} />);
    await user.type(screen.getByPlaceholderText('Target device IP address'), '10.0.0.12');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestClosed', 'blocked'));
    expect(screen.getByRole('alert')).toHaveTextContent('Rejected by host');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();
    act(() => fakeLink.emit('onInputGuestError', 'no route'));
    expect(screen.getByRole('alert')).toHaveTextContent('no route');
  });

  it('kicks a paired controller and stops its stream', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      pairedSessions: [{ deviceId: 'dev-3', name: 'Phone', mode: 'remotecontrol' } as never],
    });
    render(<RemoteControlGuestTab localIdentity={identity} isMobile={false} />);
    expect(await screen.findByText('Controlling this screen')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Disconnect Phone' }));
    await waitFor(() => expect(fakeLink.mock('sendRemoteControlSignal')).toHaveBeenCalledWith('dev-3', { type: 'stop' }));
    await user.click(screen.getByRole('button', { name: 'Block Phone' }));
    await waitFor(() => expect(fakeLink.mock('blockDevice')).toHaveBeenCalledWith('dev-3', 'Phone', 'device'));
  });

  it('kicks and blocks a guest by address', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '10.0.0.30', name: '', mode: 'remotecontrol' } as never],
    });
    render(<RemoteControlGuestTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Block Remote device' }));
    await waitFor(() => expect(fakeLink.mock('blockDevice')).toHaveBeenCalledWith('10.0.0.30', 'Remote Guest', 'ip'));
    await user.click(screen.getByRole('button', { name: 'Disconnect Remote device' }));
    expect(fakeLink.mock('kickInputGuest')).toHaveBeenCalledWith('10.0.0.30');
  });

  it('approves, rejects and blocks requests to control this screen', async () => {
    const user = userEvent.setup();
    render(<RemoteControlGuestTab localIdentity={identity} isMobile={false} />);
    act(() => {
      fakeLink.emit('onInputGuestPinPending', 'a', '1', '10.0.0.1', 'A', 'remotecontrol');
      fakeLink.emit('onInputGuestPinPending', 'b', '2', '10.0.0.2', 'B', 'remotecontrol');
      fakeLink.emit('onInputGuestPinPending', 'c', '3', '10.0.0.3', 'C', 'remotecontrol');
    });
    await user.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('acceptInputGuest')).toHaveBeenCalledWith('a');
    expect(fakeLink.mock('rejectInputGuest')).toHaveBeenCalledWith('b');
    expect(fakeLink.mock('blockInputGuest')).toHaveBeenCalledWith('c');
  });
});

describe('ExtendScreenTab', () => {
  it('on a computer: lists the devices extending it and ends or blocks one', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [
        { ip: '10.0.0.40', name: 'Tablet', mode: 'extendscreen' } as never,
        { ip: '10.0.0.41', name: 'Presenter', mode: 'presenter' } as never,
      ],
    });
    render(<ExtendScreenTab localIdentity={identity} isMobile={false} />);
    expect(await screen.findByText('Tablet')).toBeInTheDocument();
    expect(screen.queryByText('Presenter')).not.toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Extend Screen Host QR' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Disconnect Tablet' }));
    expect(fakeLink.mock('kickInputGuest')).toHaveBeenCalledWith('10.0.0.40');
    expect(fakeLink.mock('blockDevice')).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Block Tablet' }));
    await waitFor(() => expect(fakeLink.mock('blockDevice')).toHaveBeenCalledWith('10.0.0.40', 'Tablet', 'ip'));
  });

  it('on a computer: approves an extend request', async () => {
    const user = userEvent.setup();
    render(<ExtendScreenTab localIdentity={identity} isMobile={false} />);
    act(() => fakeLink.emit('onInputGuestPinPending', 'e1', '2468', '10.0.0.42', 'Tab', 'extendscreen'));
    expect(screen.getByText('Extend Screen Request')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(fakeLink.mock('acceptInputGuest')).toHaveBeenCalledWith('e1');
    act(() => fakeLink.emit('onInputGuestPinPending', 'e2', '1', '10.0.0.43', 'Tab2', 'extendscreen'));
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    act(() => fakeLink.emit('onInputGuestPinPending', 'e3', '1', '10.0.0.44', 'Tab3', 'extendscreen'));
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('rejectInputGuest')).toHaveBeenCalledWith('e2');
    expect(fakeLink.mock('blockInputGuest')).toHaveBeenCalledWith('e3');
  });

  it('on a computer: extends another computer from the connect column', async () => {
    const user = userEvent.setup();
    render(<ExtendScreenTab localIdentity={identity} isMobile={false} />);
    await user.type(screen.getByPlaceholderText('Computer IP address'), '10.0.0.50{Enter}');
    expect(fakeLink.mock('joinInputGuest')).toHaveBeenCalledWith('10.0.0.50', 'My Phone', 'extendscreen');
    act(() => fakeLink.emit('onInputGuestClosed', 'rejected by host'));
    expect(screen.getByRole('alert')).toHaveTextContent('Rejected by host');
  });

  it('on a phone: shows no QR code, joins a computer and launches on admission', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<ExtendScreenTab localIdentity={identity} isMobile onLaunchGuest={onLaunch} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(fakeLink.mock('openGuestQr')).not.toHaveBeenCalled();

    await user.type(screen.getByPlaceholderText(/Computer IP address \(e\.g\./), '10.0.0.60');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestClosed', 'unsupported target'));
    expect(screen.getByRole('alert')).toHaveTextContent('Only a computer can be extended, not a phone.');

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestPinRequired', '3141'));
    expect(screen.getByText('3141')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestError', 'refused'));
    expect(screen.getByRole('alert')).toHaveTextContent('refused');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onInputGuestAdmitted', 'extendscreen', undefined, 'desktop'));
    expect(onLaunch).toHaveBeenCalledWith('desktop');
  });
});
