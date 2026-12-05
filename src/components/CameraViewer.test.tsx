// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import CameraViewer from './CameraViewer';
import type { useCameraManager } from '../utils/cameraManager';

type Snapshot = ReturnType<typeof useCameraManager>;

// The camera manager owns the connection (tested in utils/cameraManager.test.ts); the panel only shows its
// snapshot and forwards the user's choices.
const cam = vi.hoisted(() => ({
  snap: null as unknown as Snapshot,
  manager: {
    acquire: vi.fn(),
    release: vi.fn(),
    retry: vi.fn(),
    setConfig: vi.fn(),
    resetConfig: vi.fn(),
  },
}));
vi.mock('../utils/cameraManager', () => ({
  cameraManager: cam.manager,
  useCameraManager: () => cam.snap,
}));

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    deviceId: 'phone-1',
    phase: 'connecting',
    cameras: [],
    currentCamera: '0',
    facing: 'back',
    config: { mirror: false, fill: false, zoom: 1, front: false },
    residualZoom: 1,
    zoomMin: 0.5,
    zoomMax: 5,
    hasFront: true,
    cameraName: 'Link Virtual Camera',
    phones: [],
    preferredPhone: '',
    activePhone: 'phone-1',
    supported: true,
    virtualEnabled: true,
    virtualBusy: false,
    virtualError: null,
    appConnected: false,
    ...overrides,
  };
}

const ctx = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
beforeEach(() => {
  cam.snap = snapshot();
  Object.values(cam.manager).forEach((fn) => fn.mockClear());
  ctx.drawImage.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
});
afterEach(() => vi.unstubAllGlobals());

describe('CameraViewer', () => {
  it('opens as a dialog that holds the preview while it is shown', () => {
    const { unmount } = render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: /Pixel · Camera/ })).toBeInTheDocument();
    expect(cam.manager.acquire).toHaveBeenCalledWith('preview', 'phone-1');
    expect(screen.getAllByRole('status')[1]).toHaveTextContent('Waiting for the phone camera…');
    unmount();
    expect(cam.manager.release).toHaveBeenCalledWith('preview');
  });

  it('treats a manager still on another phone as connecting', () => {
    cam.snap = snapshot({ deviceId: 'other', phase: 'live' });
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Connecting…');
  });

  it('draws the newest preview picture while live', async () => {
    cam.snap = snapshot({ phase: 'live' });
    const frame = new ArrayBuffer(16);
    new DataView(frame).setBigUint64(0, 7n, true);
    fakeLink.mock('cameraPreviewFrame').mockResolvedValue(frame);
    const bitmap = { close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.resolve(bitmap)));
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Live');
    await waitFor(() => expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 960, 540));
    expect(fakeLink.mock('cameraPreviewFrame')).toHaveBeenCalledWith(0);
    // The next request asks only for a picture newer than the one shown.
    await waitFor(() => expect(fakeLink.mock('cameraPreviewFrame')).toHaveBeenCalledWith(7));
  });

  it.each([
    ['denied', /didn't allow camera access/],
    ['unavailable', /could not start its camera.*open Link on the phone/],
    ['ended', /stopped sharing its camera/],
  ] as const)('explains a %s camera and offers a retry', async (phase, message) => {
    const user = userEvent.setup();
    cam.snap = snapshot({ phase });
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(cam.manager.retry).toHaveBeenCalled();
  });

  it('forwards zoom, lens, framing, mirror and reset', async () => {
    const user = userEvent.setup();
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    const zoom = screen.getByRole('slider', { name: 'Zoom' });
    expect(zoom).toHaveAttribute('aria-valuetext', '1.0×');
    fireEvent.change(zoom, { target: { value: '2.5' } });
    expect(cam.manager.setConfig).toHaveBeenCalledWith({ zoom: 2.5 });

    const lens = screen.getByRole('group', { name: 'Camera lens' });
    expect(within(lens).getByRole('button', { name: 'Back' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(lens).getByRole('button', { name: 'Front' }));
    expect(cam.manager.setConfig).toHaveBeenCalledWith({ front: true });
    await user.click(within(lens).getByRole('button', { name: 'Back' }));
    expect(cam.manager.setConfig).toHaveBeenCalledWith({ front: false });

    const framing = screen.getByRole('group', { name: 'Framing' });
    await user.click(within(framing).getByRole('button', { name: 'Fill' }));
    expect(cam.manager.setConfig).toHaveBeenCalledWith({ fill: true });
    await user.click(within(framing).getByRole('button', { name: 'Fit' }));
    expect(cam.manager.setConfig).toHaveBeenCalledWith({ fill: false });

    await user.click(screen.getByRole('button', { name: 'Mirror' }));
    expect(cam.manager.setConfig).toHaveBeenCalledWith({ mirror: true });
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(cam.manager.resetConfig).toHaveBeenCalled();
  });

  it('hides the lens choice for a phone without a front camera', () => {
    cam.snap = snapshot({ hasFront: false });
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.queryByRole('group', { name: 'Camera lens' })).not.toBeInTheDocument();
  });

  it.each([
    [{ virtualEnabled: true }, 'apply to the camera named "Link Virtual Camera"'],
    [{ virtualEnabled: false }, 'The virtual webcam is off.'],
    [{ supported: false }, 'not available on this PC'],
  ])('says where the settings apply (%o)', (state, text) => {
    cam.snap = snapshot(state);
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getByText(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument();
  });

  it('shows a virtual camera error as an alert', () => {
    cam.snap = snapshot({ virtualError: 'The virtual webcam needs the H.264 video component.' });
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('needs the H.264 video component');
  });

  it('closes with the Close button and with Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('starts below the desktop title bar', () => {
    const bar = document.createElement('div');
    bar.className = 'desktop-titlebar';
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ bottom: 32 } as DOMRect);
    document.body.appendChild(bar);
    render(<CameraViewer deviceId="phone-1" deviceName="Pixel" onClose={() => {}} />);
    expect(screen.getByRole('dialog')).toHaveStyle({ top: '32px' });
    bar.remove();
  });
});
