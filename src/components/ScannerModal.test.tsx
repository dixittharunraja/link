// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ConnectingCard,
  IpScanField,
  PendingGuestCard,
  PendingGuestsModal,
  PrimaryButton,
  ScannerModal,
} from './ModalDialog';
import ModalDialog from './ModalDialog';
import { ConfirmDialog, InputDialog, ModalCloseButton } from './DialogCard';
import { fakeLink } from '../test/fakeLink';

const jsqr = vi.hoisted(() => ({ result: null as { data: string } | null }));
vi.mock('jsqr', () => ({ default: vi.fn(() => jsqr.result) }));

interface FakeTrack {
  label: string;
  stop: ReturnType<typeof vi.fn>;
}
function fakeStream(label: string) {
  const track: FakeTrack = { label, stop: vi.fn() };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream };
}

type Win = Window & { BarcodeDetector?: unknown };
const media = {
  getUserMedia: vi.fn<(c: MediaStreamConstraints) => Promise<MediaStream>>(),
  enumerateDevices: vi.fn<() => Promise<MediaDeviceInfo[]>>(),
};

const camera = (label: string, deviceId: string) => ({ kind: 'videoinput', label, deviceId }) as MediaDeviceInfo;

beforeEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: media });
  media.enumerateDevices.mockResolvedValue([]);
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { configurable: true, get: () => 4 });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1920 });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 1080 });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  jsqr.result = null;
});

afterEach(() => {
  delete (window as Win).BarcodeDetector;
});

function withDetector(values: string[]) {
  const detect = vi.fn(() => Promise.resolve(values.length ? [{ rawValue: values.shift() as string }] : []));
  (window as Win).BarcodeDetector = class {
    detect = detect;
  };
  return detect;
}

describe('ScannerModal', () => {
  it('renders nothing while closed and never opens the camera', () => {
    const { container } = render(<ScannerModal open={false} onClose={() => {}} onDecoded={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    expect(media.getUserMedia).not.toHaveBeenCalled();
  });

  it('picks a real camera over a virtual one, decodes a link code, and stops the camera on close', async () => {
    media.enumerateDevices.mockResolvedValue([camera('OBS Virtual Camera', 'virt'), camera('HD Webcam', 'real')]);
    const { stream, track } = fakeStream('HD Webcam');
    media.getUserMedia.mockResolvedValue(stream);
    withDetector(['link:10.0.0.5:1716']);
    const onDecoded = vi.fn();
    const { rerender } = render(<ScannerModal open onClose={() => {}} onDecoded={onDecoded} title="Scan it" />);
    expect(screen.getByRole('dialog', { name: 'Scan it' })).toBeInTheDocument();
    expect(screen.getByText('Initializing camera...')).toBeInTheDocument();
    await waitFor(() => expect(onDecoded).toHaveBeenCalledWith('10.0.0.5'));
    const video = (media.getUserMedia.mock.calls[0][0].video ?? {}) as MediaTrackConstraints;
    expect(video.deviceId).toEqual({ exact: 'real' });
    rerender(<ScannerModal open={false} onClose={() => {}} onDecoded={onDecoded} />);
    expect(track.stop).toHaveBeenCalled();
  });

  it('switches away from a virtual default camera once names are readable', async () => {
    const first = fakeStream('Link Virtual Camera');
    const second = fakeStream('USB Camera');
    media.getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    media.enumerateDevices.mockResolvedValueOnce([]).mockResolvedValueOnce([camera('USB Camera', 'usb')]);
    withDetector(['linkpair:abc']);
    const onDecoded = vi.fn();
    render(<ScannerModal open onClose={() => {}} onDecoded={onDecoded} />);
    // A pairing code is passed on whole.
    await waitFor(() => expect(onDecoded).toHaveBeenCalledWith('linkpair:abc'));
    expect(first.track.stop).toHaveBeenCalled();
    expect(media.getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('remembers a verified tool code and hands back its addresses', async () => {
    media.getUserMedia.mockResolvedValue(fakeStream('Cam').stream);
    const fp = 'a'.repeat(64);
    const token = 'b'.repeat(32);
    withDetector([`link:10.0.0.5,10.0.0.6:1717:${fp}:${token}`]);
    const onDecoded = vi.fn();
    render(<ScannerModal open onClose={() => {}} onDecoded={onDecoded} />);
    await waitFor(() => expect(onDecoded).toHaveBeenCalledWith('10.0.0.5,10.0.0.6'));
    expect(fakeLink.mock('rememberGuestScan')).toHaveBeenCalledWith('10.0.0.5,10.0.0.6', fp, token);
  });

  it('falls back to jsQR without BarcodeDetector and reads a web address', async () => {
    media.getUserMedia.mockResolvedValue(fakeStream('Cam').stream);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          drawImage,
          getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
        }) as unknown as CanvasRenderingContext2D,
    );
    jsqr.result = { data: 'https://192.168.1.4:9000/portal' };
    const onDecoded = vi.fn();
    render(<ScannerModal open onClose={() => {}} onDecoded={onDecoded} />);
    await waitFor(() => expect(onDecoded).toHaveBeenCalledWith('192.168.1.4'));
    // A 1920x1080 frame is scaled down to 960 wide before decoding.
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 960, 540);
  });

  it('asks for camera permission on a phone and uses the back camera', async () => {
    fakeLink.setMobile(true);
    media.getUserMedia.mockResolvedValue(fakeStream('Back').stream);
    withDetector(['10.0.0.9']);
    const onDecoded = vi.fn();
    render(<ScannerModal open onClose={() => {}} onDecoded={onDecoded} />);
    await waitFor(() => expect(onDecoded).toHaveBeenCalledWith('10.0.0.9'));
    expect(fakeLink.mock('requestPermissions')).toHaveBeenCalledWith('camera');
    const video = (media.getUserMedia.mock.calls[0][0].video ?? {}) as MediaTrackConstraints;
    expect(video.facingMode).toEqual({ ideal: 'environment' });
  });

  it('tells the user and closes when the camera cannot be opened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    media.getUserMedia.mockRejectedValue(new Error('NotAllowedError'));
    const onClose = vi.fn();
    render(<ScannerModal open onClose={onClose} onDecoded={() => {}} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(alert).toHaveBeenCalledWith('Could not access camera: NotAllowedError');
  });

  it('closes from its close button, the backdrop and Escape', async () => {
    media.getUserMedia.mockResolvedValue(fakeStream('Cam').stream);
    withDetector([]);
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<ScannerModal open onClose={onClose} onDecoded={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Close scanner' }));
    await user.click(screen.getByRole('dialog'));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('ScannerModal camera lifecycle', () => {
  it('shows the picture and the scan line only once the camera plays', async () => {
    media.getUserMedia.mockResolvedValue(fakeStream('Cam').stream);
    withDetector([]);
    const { container } = render(<ScannerModal open onClose={() => {}} onDecoded={() => {}} />);
    expect(container.querySelector('.dlg-scanner-laser')).toBeNull();
    await waitFor(() => expect(media.getUserMedia).toHaveBeenCalled());
    fireEvent.play(container.querySelector('video') as HTMLVideoElement);
    expect(screen.queryByText('Initializing camera...')).not.toBeInTheDocument();
    expect(container.querySelector('.dlg-scanner-laser')).not.toBeNull();
  });

  it('ignores a refused play() when the scanner closes before the first frame', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.reject(new Error('AbortError')));
    const { track, stream } = fakeStream('Cam');
    media.getUserMedia.mockResolvedValue(stream);
    withDetector([]);
    const { rerender } = render(<ScannerModal open onClose={() => {}} onDecoded={() => {}} />);
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    rerender(<ScannerModal open={false} onClose={() => {}} onDecoded={() => {}} />);
    expect(track.stop).toHaveBeenCalled();
  });

  it('stops a camera that finishes opening after the scanner closed', async () => {
    const { track, stream } = fakeStream('Cam');
    let finishOpening: (s: MediaStream) => void = () => {};
    media.getUserMedia.mockImplementation(() => new Promise<MediaStream>((resolve) => (finishOpening = resolve)));
    const { rerender } = render(<ScannerModal open onClose={() => {}} onDecoded={() => {}} />);
    await waitFor(() => expect(media.getUserMedia).toHaveBeenCalled());
    rerender(<ScannerModal open={false} onClose={() => {}} onDecoded={() => {}} />);
    finishOpening(stream);
    await waitFor(() => expect(track.stop).toHaveBeenCalled());
  });

  it('falls back to jsQR when the native detector fails', async () => {
    media.getUserMedia.mockResolvedValue(fakeStream('Cam').stream);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          drawImage: vi.fn(),
          getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
        }) as unknown as CanvasRenderingContext2D,
    );
    (window as Win).BarcodeDetector = class {
      detect = () => Promise.reject(new Error('model missing'));
    };
    jsqr.result = { data: '10.0.0.8' };
    const onDecoded = vi.fn();
    render(<ScannerModal open onClose={() => {}} onDecoded={onDecoded} />);
    await waitFor(() => expect(onDecoded).toHaveBeenCalledWith('10.0.0.8'));
  });
});

describe('IpScanField', () => {
  it('reports typing, Enter and the scan button', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEnter = vi.fn();
    const onScan = vi.fn();
    render(<IpScanField value="" onChange={onChange} onEnter={onEnter} onScanClick={onScan} placeholder="Address" />);
    await user.type(screen.getByPlaceholderText('Address'), '1{Enter}');
    expect(onChange).toHaveBeenCalledWith('1');
    expect(onEnter).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    expect(onScan).toHaveBeenCalled();
  });

  it('has no scan button without a handler', () => {
    render(<IpScanField value="" onChange={() => {}} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('guest request cards', () => {
  it('lists each pending guest and routes the answer by connection id', async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    const onReject = vi.fn();
    const onBlock = vi.fn();
    render(
      <PendingGuestsModal
        guests={[
          { connId: 'c1', pin: '1111', remoteAddress: '::ffff:10.0.0.3', deviceName: 'Tablet' },
          { connId: 'c2', pin: '2222', remoteAddress: '10.0.0.4' },
        ]}
        title="Join request"
        acceptLabel="Let in"
        iconType="audio"
        onAccept={onAccept}
        onReject={onReject}
        onBlock={onBlock}
      />,
    );
    expect(screen.getByText('From Tablet (10.0.0.3)')).toBeInTheDocument();
    expect(screen.getByText('From Guest (10.0.0.4)')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Let in' })[1]);
    expect(onAccept).toHaveBeenCalledWith('c2');
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    expect(onReject).toHaveBeenCalledWith('c1');
    await user.click(screen.getAllByRole('button', { name: 'Block' })[0]);
    expect(onBlock).toHaveBeenCalledWith('c1');
  });

  it('names the guest and what it wants when given a subtitle, and offers no Block without a handler', () => {
    render(
      <PendingGuestsModal
        guests={[{ connId: 'c1', pin: '', remoteAddress: '10.0.0.3', deviceName: 'Tablet' }]}
        subtitle="wants to listen"
        onAccept={() => {}}
        onReject={() => {}}
      />,
    );
    expect(screen.getByText('Tablet wants to listen (10.0.0.3)')).toBeInTheDocument();
    expect(screen.getByText(/scanned the QR code on your screen/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Block' })).not.toBeInTheDocument();
  });

  it('renders nothing without guests', () => {
    const { container } = render(<PendingGuestsModal guests={[]} onAccept={() => {}} onReject={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws an icon for every request kind', () => {
    const kinds = ['trust', 'joystick', 'audio', 'mic', 'portal', 'presenter', 'input', 'walkie', 'default'] as const;
    for (const iconType of kinds) {
      const { container, unmount } = render(
        <PendingGuestCard guest={{ connId: 'x', pin: '1', remoteAddress: 'a' }} iconType={iconType} onAccept={() => {}} onReject={() => {}} />,
      );
      expect(container.querySelector('svg')).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'Block' })).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe('ConnectingCard and PrimaryButton', () => {
  it('waits, then shows the PIN to compare, and cancels', async () => {
    const onCancel = vi.fn();
    const { rerender } = render(<ConnectingCard targetLabel="Office PC" phase="connecting" onCancel={onCancel} waitingLabel="Hold on" />);
    expect(screen.getByText('Connecting to Office PC...')).toBeInTheDocument();
    expect(screen.getByText('Hold on')).toBeInTheDocument();
    rerender(<ConnectingCard targetLabel="Office PC" phase="waiting-pin" pin="9876" onCancel={onCancel} />);
    expect(screen.getByText('9876')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('PrimaryButton does nothing while disabled', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<PrimaryButton onClick={onClick} disabled>Go</PrimaryButton>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).not.toHaveBeenCalled();
    rerender(<PrimaryButton onClick={onClick}>Go</PrimaryButton>);
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe('ModalDialog extras', () => {
  it('shows a code to compare', () => {
    render(<ModalDialog type="pin" title="Pairing" pin="123456" onCancel={() => {}} />);
    expect(screen.getByText('123456')).toBeInTheDocument();
    expect(screen.getByText('Check that the other device shows the same code')).toBeInTheDocument();
  });
});

describe('DialogCard dialogs', () => {
  it('ConfirmDialog is named by its title and confirms or cancels', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog title="Remove device" message="Sure?" onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('dialog', { name: 'Remove device' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onConfirm).toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });

  it('InputDialog edits a value and submits on Enter', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    render(<InputDialog title="Rename" subtitle="New name" value="Old" onChange={onChange} onSubmit={onSubmit} onCancel={() => {}} confirmLabel="Rename it" />);
    const input = screen.getByRole('textbox', { name: 'Rename' });
    expect(input).toHaveFocus();
    await user.type(input, 'x{Enter}');
    expect(onChange).toHaveBeenCalledWith('Oldx');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Rename it' }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('ModalCloseButton closes with its label', async () => {
    const onClose = vi.fn();
    render(<ModalCloseButton onClose={onClose} ariaLabel="Close panel" />);
    const button = screen.getByRole('button', { name: 'Close panel' });
    const user = userEvent.setup();
    await user.hover(button);
    await user.unhover(button);
    await user.click(button);
    expect(onClose).toHaveBeenCalled();
  });
});
