// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import FileTransferTab from './FileTransferTab';
import { toast } from '../utils/toast';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));

// The portal: this device receives (shows a QR code, admits guests by PIN), sends to another device by
// address, or serves a web page for browsers. Both sides can offer files to the other once connected.
const identity = { deviceId: 'me', deviceName: 'Desk', ipAddress: '192.168.1.60', ipAddresses: ['192.168.1.60', '10.8.0.2'] };

function renderTab(props: Partial<React.ComponentProps<typeof FileTransferTab>> = {}) {
  return render(<FileTransferTab isMobile={false} localIdentity={identity} {...props} />);
}

describe('FileTransferTab receiving', () => {
  it('starts the receiver on open and shows its QR code and address', async () => {
    renderTab();
    expect(screen.getByRole('status')).toHaveTextContent('Starting the receiver…');
    expect(await screen.findByRole('img', { name: 'Portal QR Code' })).toBeInTheDocument();
    expect(fakeLink.mock('startPortalReceive')).toHaveBeenCalledWith(false);
    expect(screen.getByText('192.168.1.60')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Connect to a device' })).toBeInTheDocument();
  });

  it('offers a retry when the receiver cannot start', async () => {
    const user = userEvent.setup();
    fakeLink.mock('startPortalReceive').mockResolvedValueOnce({ started: false, error: 'port in use' });
    renderTab();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not start receiving: port in use');
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('img', { name: 'Portal QR Code' })).toBeInTheDocument();
    expect(fakeLink.mock('startPortalReceive')).toHaveBeenCalledTimes(2);
  });

  it('says so when the receiver stops itself after idling, and restarts it', async () => {
    const user = userEvent.setup();
    const info = vi.spyOn(toast, 'info');
    renderTab();
    await screen.findByRole('img', { name: 'Portal QR Code' });
    act(() => fakeLink.emit('onPortalStopped', 'idle'));
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/Receiving stopped after 10 minutes/));
    expect(screen.getByRole('status')).toHaveTextContent(/Receiving stopped/);
    expect(screen.queryByRole('img', { name: 'Portal QR Code' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start receiving again' }));
    expect(await screen.findByRole('img', { name: 'Portal QR Code' })).toBeInTheDocument();
  });

  it('shows a receive-side portal error in the receive panel', async () => {
    renderTab();
    await screen.findByRole('img', { name: 'Portal QR Code' });
    act(() => fakeLink.emit('onPortalError', 'disk full'));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not start receiving: disk full');
  });

  it('asks before a guest may send, and rejects or blocks others', async () => {
    const user = userEvent.setup();
    renderTab();
    act(() => fakeLink.emit('onPortalGuestPinPending', 'g1', '1234', '10.0.0.2', 'Phone'));
    expect(screen.getByText('File transfer request')).toBeInTheDocument();
    expect(screen.getByText(/Phone wants to connect for file transfer/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(fakeLink.mock('acceptPortalGuest')).toHaveBeenCalledWith('g1');

    act(() => {
      fakeLink.emit('onPortalGuestPinPending', 'g2', '1', '10.0.0.3', 'B');
      fakeLink.emit('onPortalGuestPinPending', 'g3', '2', '10.0.0.4', 'C');
    });
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    expect(fakeLink.mock('rejectPortalGuest')).toHaveBeenCalledWith('g2');
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('blockPortalGuest')).toHaveBeenCalledWith('g3');
  });

  it('as host: lists the guest’s files, downloads them into a chosen folder and tracks progress', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('img', { name: 'Portal QR Code' });
    act(() => fakeLink.emit('onPortalConnectionAdmitted', 'c1', 'Pixel'));
    expect(screen.getByRole('status')).toHaveTextContent('Connected with Pixel');
    expect(screen.getByText(/has not shared any files yet/)).toBeInTheDocument();

    act(() => fakeLink.emit('onPortalPeerFilesChanged', [
      { id: 'f1', name: 'photo.jpg', size: 2048 },
      { id: 'f2', name: 'notes.txt', size: 10 },
    ]));
    expect(screen.getByText('Available from the other device (2)')).toBeInTheDocument();

    // Cancelling the folder picker downloads nothing.
    await user.click(screen.getByRole('button', { name: 'Download photo.jpg' }));
    expect(fakeLink.mock('requestPortalDownload')).not.toHaveBeenCalled();

    fakeLink.mock('pickPortalSaveDir').mockResolvedValue('C:\\Downloads');
    await user.click(screen.getByRole('button', { name: 'Download photo.jpg' }));
    expect(fakeLink.mock('requestPortalDownload')).toHaveBeenCalledWith('f1', 'C:\\Downloads');
    expect(screen.getByRole('button', { name: 'Download photo.jpg' })).toBeDisabled();

    act(() => fakeLink.emit('onPortalTransferStarted', 'c1', 'photo.jpg', 2048));
    act(() => fakeLink.emit('onPortalTransferProgress', 'c1', 1024, 2048));
    expect(screen.getByRole('progressbar', { name: 'Downloading photo.jpg' })).toHaveAttribute('aria-valuenow', '50');
    // Progress for another connection is ignored.
    act(() => fakeLink.emit('onPortalTransferProgress', 'other', 2048, 2048));
    expect(screen.getByRole('progressbar', { name: 'Downloading photo.jpg' })).toHaveAttribute('aria-valuenow', '50');

    act(() => fakeLink.emit('onPortalTransferComplete', 'c1', 'C:\\Downloads\\photo.jpg'));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByText('Downloaded files:')).toBeInTheDocument();
    expect(screen.getByTitle('C:\\Downloads\\photo.jpg')).toHaveTextContent('photo.jpg');

    await user.click(screen.getByRole('button', { name: 'Download all' }));
    expect(fakeLink.mock('requestPortalDownload')).toHaveBeenCalledWith('f2', 'C:\\Downloads');

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(fakeLink.mock('disconnectPortalConnection')).toHaveBeenCalledWith('c1');
    expect(await screen.findByRole('img', { name: 'Portal QR Code' })).toBeInTheDocument();
  });

  it('as host: only the connection in use clears the peer’s files when it closes', async () => {
    renderTab();
    act(() => fakeLink.emit('onPortalConnectionAdmitted', 'c1', 'Pixel'));
    act(() => fakeLink.emit('onPortalPeerFilesChanged', [{ id: 'f1', name: 'a.bin', size: 1 }]));
    act(() => fakeLink.emit('onPortalConnectionClosed', 'loser'));
    expect(screen.getByText('a.bin')).toBeInTheDocument();
    act(() => fakeLink.emit('onPortalConnectionClosed', 'c1'));
    expect(screen.queryByText('a.bin')).not.toBeInTheDocument();
    expect(screen.queryByText(/Connected with/)).not.toBeInTheDocument();
  });
});

describe('FileTransferTab web portal', () => {
  it('switches to the web portal, copies its address and serves picked files', async () => {
    const user = userEvent.setup();
    fakeLink.mock('startPortalReceive').mockImplementation((web?: boolean) =>
      Promise.resolve(web ? { started: true, port: 8080 } : { started: true }));
    renderTab();
    await screen.findByRole('img', { name: 'Portal QR Code' });
    // Link-to-Link is TLS with pinned keys already: no browser warning to explain.
    expect(screen.queryByText(/browser will warn/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Web share mode' }));
    expect(fakeLink.mock('endPortalReceive')).toHaveBeenCalled();
    expect(fakeLink.mock('startPortalReceive')).toHaveBeenLastCalledWith(true);
    expect(await screen.findByText('https://192.168.1.60:8080')).toBeInTheDocument();
    // The browser warns about the home-network certificate once; the screen says that is expected.
    expect(screen.getByText(/browser will warn/)).toBeInTheDocument();
    expect(screen.getByText('Web portal')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(await navigator.clipboard.readText()).toBe('https://192.168.1.60:8080');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy https://10.8.0.2:8080' }));
    expect(await navigator.clipboard.readText()).toBe('https://10.8.0.2:8080');

    fakeLink.mock('pickPortalFiles').mockResolvedValueOnce([
      { localPath: 'C:\\a.txt', relPath: 'a.txt' },
      { localPath: 'C:\\b.txt', relPath: 'b.txt' },
    ]);
    await user.click(screen.getByRole('button', { name: 'Add files' }));
    expect(fakeLink.mock('pickPortalFiles')).toHaveBeenCalledWith('file');
    expect(await screen.findByText('2 files available on the browser page:')).toBeInTheDocument();
    await waitFor(() => expect(fakeLink.mock('setPortalDownloads')).toHaveBeenLastCalledWith([
      { name: 'a.txt', localPath: 'C:\\a.txt' },
      { name: 'b.txt', localPath: 'C:\\b.txt' },
    ]));

    // The same file picked twice is listed once.
    fakeLink.mock('pickPortalFiles').mockResolvedValueOnce([{ localPath: 'C:\\a.txt', relPath: 'a.txt' }]);
    await user.click(screen.getByRole('button', { name: 'Add folder' }));
    expect(fakeLink.mock('pickPortalFiles')).toHaveBeenLastCalledWith('directory');
    await user.click(screen.getByRole('button', { name: 'Remove b.txt' }));
    expect(screen.getByText('1 file available on the browser page:')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Stop web share/ }));
    expect(fakeLink.mock('startPortalReceive')).toHaveBeenLastCalledWith(false);
    expect(await screen.findByRole('switch', { name: 'Web share mode' })).toHaveAttribute('aria-checked', 'false');
  });

  it('reopens a running web portal in its mode, with the files it still shares', async () => {
    fakeLink.mock('getPortalStatus').mockResolvedValue({
      receiving: true,
      webMode: true,
      port: 8123,
      stagedFiles: [{ name: 'deck.pdf', localPath: 'C:\\deck.pdf' }],
    });
    fakeLink.mock('startPortalReceive').mockResolvedValue({ started: true, port: 8123 });
    renderTab();
    expect(await screen.findByText('deck.pdf')).toBeInTheDocument();
    expect(await screen.findByText('https://192.168.1.60:8123')).toBeInTheDocument();
    expect(fakeLink.mock('startPortalReceive')).toHaveBeenCalledWith(true);
    await waitFor(() => expect(fakeLink.mock('setPortalDownloads')).toHaveBeenCalledWith([{ name: 'deck.pdf', localPath: 'C:\\deck.pdf' }]));
  });

  it('adds dropped files on a computer', async () => {
    fakeLink.mock('getPortalStatus').mockResolvedValue({ receiving: true, webMode: true });
    renderTab();
    const heading = await screen.findByRole('heading', { name: 'Share files with a browser' });
    const file = new File(['x'], 'dropped.png');
    fireEvent.drop(heading.parentElement!.parentElement!, { dataTransfer: { files: [file] } });
    expect(await screen.findByText('dropped.png')).toBeInTheDocument();
  });

  it('falls back to a toast when the web QR code cannot be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const toastError = vi.spyOn(toast, 'error');
    const qr = await import('../utils/qr');
    vi.spyOn(qr, 'createLinkQrDataUrl').mockRejectedValue(new Error('no canvas'));
    fakeLink.mock('getPortalStatus').mockResolvedValue({ receiving: true, webMode: true });
    renderTab();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Could not create the QR code. Use the address shown instead.'));
  });
});

describe('FileTransferTab sending', () => {
  it('connects to a receiver, verifies the PIN, sends with progress and returns to idle', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText('Other device’s IP address'), '10.0.0.9{Enter}');
    expect(fakeLink.mock('joinPortalGuest')).toHaveBeenCalledWith('10.0.0.9', []);
    expect(screen.getByText('Connecting to 10.0.0.9...')).toBeInTheDocument();

    act(() => fakeLink.emit('onPortalPinComputed', '5150'));
    expect(screen.getByText('5150')).toBeInTheDocument();

    act(() => fakeLink.emit('onPortalAdmitted', 'Office PC'));
    expect(screen.getByRole('status')).toHaveTextContent('Connected with Office PC');

    fakeLink.mock('pickPortalFiles').mockResolvedValueOnce([{ localPath: 'C:\\big.iso', relPath: 'big.iso' }]);
    await user.click(screen.getByRole('button', { name: 'Add files' }));
    expect(await screen.findByText('Your shared files (1)')).toBeInTheDocument();

    act(() => fakeLink.emit('onPortalFileStarted', 0, 1, 'big.iso'));
    expect(screen.getByText('Preparing…')).toBeInTheDocument();
    act(() => fakeLink.emit('onPortalSendProgress', 512, 1024));
    expect(screen.getByRole('progressbar', { name: 'Uploading big.iso' })).toHaveAttribute('aria-valuenow', '50');

    act(() => fakeLink.emit('onPortalSendComplete'));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    act(() => fakeLink.emit('onPortalEnded'));
    expect(await screen.findByRole('img', { name: 'Portal QR Code' })).toBeInTheDocument();
  });

  it('shows a send error, a rejection, and treats a clean close as no error', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText('Other device’s IP address'), '10.0.0.9');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onPortalError', 'connection refused'));
    expect(screen.getByRole('alert')).toHaveTextContent('connection refused');

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onPortalClosed', 'rejected by host'));
    expect(screen.getByRole('alert')).toHaveTextContent('The other device declined the connection.');

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onPortalClosed', 'normal closure'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('cancels while connecting, and disconnects once connected', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText('Other device’s IP address'), '10.0.0.9');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leavePortalSend')).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onPortalAdmitted'));
    expect(screen.getByRole('status')).toHaveTextContent('Connected with Peer');
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(fakeLink.mock('leavePortalSend')).toHaveBeenCalledTimes(2);
  });

  it('restores a running send session', async () => {
    fakeLink.mock('getPortalStatus').mockResolvedValue({ connected: true, isHost: false, peerName: 'Laptop' });
    renderTab();
    expect(await screen.findByText('Connected with Laptop')).toBeInTheDocument();
  });

  it('restores a hosted connection', async () => {
    fakeLink.mock('getPortalStatus').mockResolvedValue({ receiving: true, connected: true, isHost: true, connId: 'c7' });
    renderTab();
    expect(await screen.findByText('Connected with Peer')).toBeInTheDocument();
  });
});

describe('FileTransferTab on a phone', () => {
  it('stages files shared in from another app once, and picks more as content URIs', async () => {
    const user = userEvent.setup();
    const handled = vi.fn();
    renderTab({ isMobile: true, incomingFiles: ['content://media/My%20Photo.jpg'], onIncomingFilesHandled: handled });
    expect(handled).toHaveBeenCalledTimes(1);

    await user.type(screen.getByPlaceholderText('Other device’s IP address'), '10.0.0.9');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(fakeLink.mock('joinPortalGuest')).toHaveBeenCalledWith('10.0.0.9', [
      { localPath: 'content://media/My%20Photo.jpg', relPath: 'My Photo.jpg' },
    ]);
    act(() => fakeLink.emit('onPortalAdmitted', 'PC'));
    expect(screen.getByText('My Photo.jpg')).toBeInTheDocument();

    fakeLink.mock('pickPortalFiles').mockResolvedValueOnce(['content://docs/report.pdf']);
    await user.click(screen.getByRole('button', { name: 'Add files' }));
    expect(fakeLink.mock('pickPortalFiles')).toHaveBeenLastCalledWith();
    expect(await screen.findByText('report.pdf')).toBeInTheDocument();

    // A phone saves into its Downloads without asking for a folder.
    act(() => fakeLink.emit('onPortalPeerFilesChanged', [{ id: 'x', name: 'x.zip', size: 3 }]));
    await user.click(screen.getByRole('button', { name: 'Download x.zip' }));
    expect(fakeLink.mock('pickPortalSaveDir')).not.toHaveBeenCalled();
    expect(fakeLink.mock('requestPortalDownload')).toHaveBeenCalledWith('x', undefined);
  });

  it('unsubscribes every portal event when closed', () => {
    const { unmount } = renderTab({ isMobile: true });
    expect(fakeLink.listenerCount('onPortalStopped')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onPortalStopped')).toBe(0);
    expect(fakeLink.listenerCount('onPortalAdmitted')).toBe(0);
  });
});

// Every request the tool makes is awaited; a failure shows where the user is looking instead of being lost.
describe('FileTransferTab when a request fails', () => {
  it('shows why the receiver could not start when the request itself fails', async () => {
    fakeLink.mock('startPortalReceive').mockRejectedValueOnce(new Error('no socket'));
    renderTab();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start receiving: no socket');
  });

  it('says so when the address cannot be copied, and does not claim it was', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getPortalStatus').mockResolvedValue({ receiving: true, webMode: true });
    renderTab();
    const copy = await screen.findByRole('button', { name: 'Copy address' });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(copy);
    expect(toastError).toHaveBeenCalledWith('Could not copy the address: denied');
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeInTheDocument();
  });

  it('still starts the other mode when ending the old portal fails', async () => {
    const user = userEvent.setup();
    fakeLink.mock('endPortalReceive').mockRejectedValueOnce(new Error('gone'));
    renderTab();
    await screen.findByRole('img', { name: 'Portal QR Code' });
    await user.click(screen.getByRole('switch', { name: 'Web share mode' }));
    await waitFor(() => expect(fakeLink.mock('startPortalReceive')).toHaveBeenLastCalledWith(true));
  });

  it('shows a failed connect as the send error', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinPortalGuest').mockRejectedValueOnce(new Error('unreachable'));
    renderTab();
    await user.type(screen.getByPlaceholderText('Other device’s IP address'), '10.0.0.9{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not connect: unreachable');
  });

  it('toasts a failed answer to a guest, file pick, share update and cancel', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('setPortalDownloads').mockRejectedValue(new Error('portal down'));
    renderTab();
    await screen.findByRole('img', { name: 'Portal QR Code' });
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Could not share the files: portal down'));

    fakeLink.mock('acceptPortalGuest').mockRejectedValueOnce(new Error('expired'));
    act(() => fakeLink.emit('onPortalGuestPinPending', 'g1', '1234', '10.0.0.2', 'Phone'));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(toastError).toHaveBeenCalledWith('Could not answer the request: expired');

    fakeLink.mock('leavePortalSend').mockRejectedValueOnce(new Error('stuck'));
    await user.type(screen.getByPlaceholderText('Other device’s IP address'), '10.0.0.9{Enter}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(toastError).toHaveBeenCalledWith('Could not disconnect: stuck');

    fakeLink.mock('pickPortalFiles').mockRejectedValueOnce(new Error('picker closed'));
    await user.click(screen.getByRole('switch', { name: 'Web share mode' }));
    await user.click(await screen.findByRole('button', { name: 'Add files' }));
    expect(toastError).toHaveBeenCalledWith('Could not add the files: picker closed');
  });

  it('frees the Download button and says so when a download request fails', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    renderTab();
    act(() => fakeLink.emit('onPortalConnectionAdmitted', 'c1', 'Pixel'));
    act(() => fakeLink.emit('onPortalPeerFilesChanged', [
      { id: 'f1', name: 'photo.jpg', size: 2048 },
      { id: 'f2', name: 'notes.txt', size: 10 },
    ]));

    fakeLink.mock('pickPortalSaveDir').mockRejectedValueOnce(new Error('no dialog'));
    await user.click(screen.getByRole('button', { name: 'Download photo.jpg' }));
    expect(toastError).toHaveBeenCalledWith('Download failed: no dialog');
    expect(fakeLink.mock('requestPortalDownload')).not.toHaveBeenCalled();

    fakeLink.mock('pickPortalSaveDir').mockResolvedValue('C:/Downloads');
    fakeLink.mock('requestPortalDownload').mockRejectedValueOnce(new Error('peer left'));
    await user.click(screen.getByRole('button', { name: 'Download photo.jpg' }));
    expect(toastError).toHaveBeenCalledWith('Download failed: peer left');
    expect(screen.getByRole('button', { name: 'Download photo.jpg' })).toBeEnabled();

    fakeLink.mock('requestPortalDownload').mockRejectedValueOnce(new Error('busy'));
    await user.click(screen.getByRole('button', { name: 'Download all' }));
    expect(toastError).toHaveBeenCalledWith('Download failed: busy');

    fakeLink.mock('disconnectPortalConnection').mockRejectedValueOnce(new Error('already closed'));
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(toastError).toHaveBeenCalledWith('Could not disconnect: already closed');
  });
});

describe('FileTransferTab drop areas', () => {
  it('accept drags on a computer, and a phone ignores drops', async () => {
    const { unmount } = renderTab();
    const connectColumn = screen.getByRole('heading', { name: 'Connect to a device' }).parentElement!;
    expect(fireEvent.dragOver(connectColumn)).toBe(false);
    act(() => fakeLink.emit('onPortalConnectionAdmitted', 'c1', 'Pixel'));
    const zone = screen.getByText('Drag files here or').parentElement!;
    expect(fireEvent.dragOver(zone)).toBe(false);
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'a.txt')] } });
    expect(await screen.findByText('Your shared files (1)')).toBeInTheDocument();
    unmount();

    renderTab({ isMobile: true });
    act(() => fakeLink.emit('onPortalConnectionAdmitted', 'c1', 'Pixel'));
    fireEvent.drop(screen.getByText('Drag files here or').parentElement!, { dataTransfer: { files: [new File(['x'], 'b.txt')] } });
    expect(screen.getByText('Your shared files (0)')).toBeInTheDocument();
  });

  it('accepts drags on the web share column', async () => {
    fakeLink.mock('getPortalStatus').mockResolvedValue({ receiving: true, webMode: true });
    renderTab();
    const heading = await screen.findByRole('heading', { name: 'Share files with a browser' });
    expect(fireEvent.dragOver(heading.parentElement!.parentElement!)).toBe(false);
  });
});
