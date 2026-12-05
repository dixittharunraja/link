// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React, { useRef } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RemoteOverlays from './RemoteOverlays';
import WalkieTalkieModal from './WalkieTalkieModal';
import { useRemoteSessions } from '../../hooks/useRemoteSessions';
import type { PresenterMoveHandler } from '../PresenterDotOverlay';
import { fakeLink, LOCAL_IDENTITY } from '../../test/fakeLink';
import { makePeer, peerMap } from '../../test/peers';
import { GUEST_REMOTE_CONTROL_ID } from '../../utils/platform';

// The overlays themselves are tested on their own; here they are stand-ins that show what they were given.
interface StubProps {
  deviceId?: string;
  host?: string;
  deviceName?: string;
  hostDeviceType?: string;
  secondScreen?: boolean;
  onClose: () => void;
  onDisconnected?: () => void;
}
const stub = (label: string) => ({
  default: (props: StubProps) => (
    <div role="region" aria-label={label}>
      <span>{[props.deviceId ?? props.host, props.deviceName, props.hostDeviceType, props.secondScreen ? 'second' : ''].filter(Boolean).join('|')}</span>
      <button type="button" onClick={props.onClose}>close {label}</button>
      {props.onDisconnected && <button type="button" onClick={props.onDisconnected}>drop {label}</button>}
    </div>
  ),
});
vi.mock('../PresenterOverlay', () => stub('presenter'));
vi.mock('../RemoteInputOverlay', () => stub('touchpad'));
vi.mock('../RemoteControlViewer', () => stub('viewer'));
vi.mock('../CameraViewer', () => stub('camera'));
vi.mock('../JoystickOverlay', () => stub('joystick'));
vi.mock('../WalkieTalkieTab', () => ({
  default: ({ onSessionActiveChange }: { onSessionActiveChange: (a: boolean) => void }) => (
    <button type="button" onClick={() => onSessionActiveChange(true)}>start talking</button>
  ),
}));

const peers = peerMap(
  makePeer({ deviceId: 'pc', name: 'Office PC', deviceType: 'desktop', ipAddress: '10.0.0.5' }),
  makePeer({ deviceId: 'phone', name: 'Pixel' }),
);

let remote: ReturnType<typeof useRemoteSessions>;
const Harness: React.FC<{ dot?: string | null; onDotClose?: () => void }> = ({ dot = null, onDotClose = () => {} }) => {
  remote = useRemoteSessions(peers);
  const moveRef = useRef<PresenterMoveHandler | null>(null);
  return (
    <RemoteOverlays
      remote={remote}
      peers={peers}
      presenterDotSourceDeviceId={dot}
      onPresenterDotClose={onDotClose}
      presenterMoveHandlerRef={moveRef}
    />
  );
};

describe('RemoteOverlays', () => {
  it('shows nothing while no session is open', () => {
    render(<Harness />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('opens the presenter overlay and leaves the guest session when it closes', async () => {
    render(<Harness />);
    act(() => remote.openInput('presenter', 'pc'));
    expect(await screen.findByRole('region', { name: 'presenter' })).toHaveTextContent('pc');
    await userEvent.setup().click(screen.getByRole('button', { name: 'close presenter' }));
    expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'presenter' })).not.toBeInTheDocument();
  });

  it('opens the touchpad overlay', async () => {
    render(<Harness />);
    act(() => remote.openInput('touchpad', 'pc'));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'close touchpad' }));
    expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('says goodbye to the joystick host on close, and just closes when the host drops it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => remote.openInput('joystick', '10.0.0.5'));
    await user.click(await screen.findByRole('button', { name: 'close joystick' }));
    expect(fakeLink.mock('sendJoystickBye')).toHaveBeenCalledWith('10.0.0.5');

    act(() => remote.openInput('joystick', '10.0.0.5'));
    await user.click(await screen.findByRole('button', { name: 'drop joystick' }));
    expect(fakeLink.mock('sendJoystickBye')).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('opens the viewer with the peer name and type, or the guest host type, and closes it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => remote.openViewer('pc', true));
    expect(await screen.findByRole('region', { name: 'viewer' })).toHaveTextContent('pc|Office PC|desktop|second');
    await user.click(screen.getByRole('button', { name: 'close viewer' }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();

    act(() => remote.openGuestViewer(false, 'tv'));
    expect(await screen.findByRole('region', { name: 'viewer' })).toHaveTextContent(`${GUEST_REMOTE_CONTROL_ID}|TV|tv`);
    // A guest host that closes the session closes the viewer.
    act(() => fakeLink.emit('onInputGuestClosed', 'kicked'));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('opens the camera viewer for a phone', async () => {
    render(<Harness />);
    act(() => remote.setActiveCameraDeviceId('phone'));
    expect(await screen.findByRole('region', { name: 'camera' })).toHaveTextContent('phone|Pixel');
    await userEvent.setup().click(screen.getByRole('button', { name: 'close camera' }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('names a device it has no name for by its kind', async () => {
    render(<Harness />);
    act(() => remote.setActiveCameraDeviceId('unknown-phone'));
    expect(await screen.findByRole('region', { name: 'camera' })).toHaveTextContent('unknown-phone|Phone');
    act(() => remote.setActiveCameraDeviceId(null));
    act(() => remote.openViewer('unknown-pc', false));
    expect(await screen.findByRole('region', { name: 'viewer' })).toHaveTextContent('unknown-pc|PC');
  });

  it('closes the overlay even when leaving the guest session fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fakeLink.mock('leaveInputGuest').mockRejectedValueOnce(new Error('gone'));
    render(<Harness />);
    act(() => remote.openInput('touchpad', 'pc'));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'close touchpad' }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('Remote input failed:', 'gone'));
    warn.mockRestore();
  });

  it('connects a tool to a paired device found by address, or to an unpaired host', async () => {
    render(<Harness />);
    await act(() => remote.handleToolConnect('touchpad', 'http://10.0.0.5:8080/x'));
    expect(await screen.findByRole('region', { name: 'touchpad' })).toHaveTextContent('pc|desktop');
    act(() => remote.closeInput());
    await act(() => remote.handleToolConnect('presenter', 'link:10.0.0.99:1716', 'tv'));
    expect(await screen.findByRole('region', { name: 'presenter' })).toHaveTextContent('10.0.0.99|tv');
    act(() => remote.closeInput());
    await act(() => remote.handleToolConnect('presenter', '   '));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});

describe('WalkieTalkieModal', () => {
  it('stays mounted but hidden while closed, and reports the session state', async () => {
    const onActive = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <WalkieTalkieModal open={false} onClose={onClose} peers={peers} localIdentity={LOCAL_IDENTITY} onSessionActiveChange={onActive} />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<WalkieTalkieModal open onClose={onClose} peers={peers} localIdentity={LOCAL_IDENTITY} onSessionActiveChange={onActive} />);
    const user = userEvent.setup();
    expect(screen.getByRole('dialog', { name: 'Walkie Talkie' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'start talking' }));
    expect(onActive).toHaveBeenCalledWith(true);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
