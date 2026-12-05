// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LocationReport } from '../types/link';
import { installLink } from '../test/mockLink';
import LocateModal from './LocateModal';

// deviceLocation.ts subscribes to the bridge once per page, so the same stand-ins are kept for the file.
let deliver: (deviceId: string, body: LocationReport) => void = () => {};
const onLocationReceived = vi.fn((cb: (deviceId: string, body: LocationReport) => void) => {
  deliver = cb;
  return () => {};
});
const requestDeviceLocation = vi.fn((_deviceId: string): Promise<unknown> => Promise.resolve());
const openExternal = vi.fn((_url: string) => Promise.resolve({ method: 'browser' as const }));

function storeFix(over: Record<string, unknown> = {}) {
  localStorage.setItem(
    'link.lastLocation.phone',
    JSON.stringify({ latitude: 48.8584, longitude: 2.2945, accuracy: 25, time: Date.now() - 120_000, fresh: false, receivedAt: Date.now(), provider: 'gps', ...over }),
  );
}

beforeEach(() => {
  localStorage.clear();
  requestDeviceLocation.mockClear();
  openExternal.mockReset();
  openExternal.mockImplementation(() => Promise.resolve({ method: 'browser' as const }));
  installLink({ onLocationReceived, requestDeviceLocation, openExternal });
});

afterEach(() => {
  Reflect.deleteProperty(window, 'link');
});

describe('LocateModal', () => {
  it('says when nothing is known about an offline device', () => {
    render(<LocateModal deviceId="phone" deviceName="Pixel" online={false} onClose={() => {}} />);
    expect(screen.getByText('No position is known for Pixel yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Maps/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Refresh/ })).toBeDisabled();
    expect(requestDeviceLocation).not.toHaveBeenCalled();
  });

  it('shows the last known position and opens it on OpenStreetMap', async () => {
    storeFix();
    const user = userEvent.setup();
    render(<LocateModal deviceId="phone" deviceName="Pixel" online={false} onClose={() => {}} />);
    expect(screen.getByText(/Last known position · ±25 m/)).toBeInTheDocument();
    expect(screen.getByText(/Taken 2 minutes ago by GPS/)).toBeInTheDocument();
    expect(screen.getByText('48.858400, 2.294500')).toBeInTheDocument();
    expect(screen.getByTitle('Map of Pixel')).toHaveAttribute('src', expect.stringMatching(/^https:\/\/www\.openstreetmap\.org\/export\/embed\.html/));

    await user.click(screen.getByRole('button', { name: /Maps/ }));
    expect(openExternal).toHaveBeenCalledWith('https://www.openstreetmap.org/?mlat=48.858400&mlon=2.294500#map=17/48.858400/2.294500');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reports a refused link instead of failing silently', async () => {
    storeFix();
    openExternal.mockImplementation(() => Promise.reject('URL not allowed'));
    const user = userEvent.setup();
    render(<LocateModal deviceId="phone" deviceName="Pixel" online={false} onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: /Maps/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open the map: URL not allowed');
  });

  it('keeps Maps disabled for a stored position that is not a real place', () => {
    storeFix({ latitude: 123 });
    render(<LocateModal deviceId="phone" deviceName="Pixel" online={false} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: /Maps/ })).toBeDisabled();
  });

  it('asks an online device for its position and shows what it answers', async () => {
    render(<LocateModal deviceId="phone" deviceName="Pixel" online onClose={() => {}} />);
    expect(requestDeviceLocation).toHaveBeenCalledWith('phone');
    expect(screen.getByText('Asking for its position…')).toBeInTheDocument();

    act(() => deliver('phone', { status: 'notAllowed' }));
    expect(screen.getByText(/has not allowed you to locate it/)).toBeInTheDocument();
    expect(screen.getByText('No position received.')).toBeInTheDocument();

    // Another device's answer is not this one's.
    act(() => deliver('tablet', { status: 'fix', latitude: 1, longitude: 1, time: Date.now() }));
    expect(screen.queryByText('1.000000, 1.000000')).not.toBeInTheDocument();

    act(() => deliver('phone', { status: 'fix', latitude: 10, longitude: 20, accuracy: 4000, time: Date.now(), fresh: true, provider: 'network' }));
    expect(screen.getByText(/Current position · ±4 km/)).toBeInTheDocument();
    expect(screen.getByText(/by Wi-Fi \/ mobile network/)).toBeInTheDocument();
  });

  it('asks again on Refresh once the first search is over', async () => {
    const user = userEvent.setup();
    render(<LocateModal deviceId="phone" deviceName="Pixel" online onClose={() => {}} />);
    const refresh = screen.getByRole('button', { name: /Refresh/ });
    expect(refresh).toBeDisabled();
    act(() => deliver('phone', { status: 'unavailable' }));
    expect(refresh).toBeEnabled();
    await user.click(refresh);
    expect(requestDeviceLocation).toHaveBeenCalledTimes(2);
  });

  it('stops searching when the request itself fails', async () => {
    requestDeviceLocation.mockImplementationOnce(() => Promise.reject('not connected'));
    render(<LocateModal deviceId="phone" deviceName="Pixel" online onClose={() => {}} />);
    expect(await screen.findByText('No position received.')).toBeInTheDocument();
  });

  it('copies the coordinates and closes on Escape', async () => {
    storeFix();
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<LocateModal deviceId="phone" deviceName="Pixel" online={false} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: /Copy/ }));
    expect(await navigator.clipboard.readText()).toBe('48.858400, 2.294500');
    expect(screen.getByRole('button', { name: /Copied/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('goes back from Copied to Copy after a moment', async () => {
    storeFix();
    const user = userEvent.setup();
    render(<LocateModal deviceId="phone" deviceName="Pixel" online={false} onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: /Copy/ }));
    expect(screen.getByRole('button', { name: /Copied/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Copy$/ }, { timeout: 2500 })).toBeInTheDocument();
  });

  it('says it is refining while an online device with a known position is asked again', () => {
    storeFix();
    render(<LocateModal deviceId="phone" deviceName="Pixel" online onClose={() => {}} />);
    expect(screen.getByText('Getting a more precise fix…')).toBeInTheDocument();
  });
});
