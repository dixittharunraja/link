// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { fakeLink, LOCAL_IDENTITY } from './test/fakeLink';
import { makeConnected } from './test/peers';

vi.mock('./utils/platform', () => ({
  IS_ANDROID: true,
  IS_TV: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

// The full-screen overlays are tested on their own; here they are stand-ins that show what App opened them with.
interface OverlayStubProps {
  deviceId?: string;
  host?: string;
  deviceName?: string;
  hostDeviceType?: string;
  secondScreen?: boolean;
  onClose: () => void;
}
const overlayStub = (label: string) => ({
  default: (props: OverlayStubProps) => (
    <div role="region" aria-label={label}>
      <span>{[props.deviceId ?? props.host, props.deviceName, props.hostDeviceType, props.secondScreen ? 'second' : ''].filter(Boolean).join('|')}</span>
      <button type="button" onClick={props.onClose}>close {label}</button>
    </div>
  ),
});
vi.mock('./components/PresenterOverlay', () => overlayStub('presenter'));
vi.mock('./components/RemoteInputOverlay', () => overlayStub('touchpad'));
vi.mock('./components/RemoteControlViewer', () => overlayStub('viewer'));
vi.mock('./components/JoystickOverlay', () => overlayStub('joystick'));

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '#devices');
  localStorage.setItem('onboarding-completed', 'true');
  fakeLink.setMobile(true);
});

const nav = () => screen.getByRole('navigation', { name: 'Main menu' });

describe('App on an Android phone', () => {
  it('uses the phone top bar and has no shell commands page', async () => {
    render(<App />);
    expect(await screen.findByRole('banner')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Window controls' })).not.toBeInTheDocument();
    expect(within(nav()).queryByRole('button', { name: 'Shell Commands' })).not.toBeInTheDocument();
    expect(within(nav()).getAllByRole('button')).toHaveLength(5);
  });

  it('runs phone setup on first run', async () => {
    localStorage.removeItem('onboarding-completed');
    render(<App />);
    await waitFor(() => expect(document.getElementById('onboarding-next-btn')).not.toBeNull());
    expect(document.querySelectorAll('.step-dot')).toHaveLength(4);
  });

  it('opens the joystick for a PC from its panel and greets it by address', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() =>
      fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'pc1', deviceName: 'Gaming PC', deviceType: 'desktop', ipAddress: '10.0.0.50' }), true),
    );
    await user.click(await screen.findByRole('button', { name: 'Gaming PC, Connected. Open controls' }));
    await user.click(await screen.findByRole('button', { name: 'Joystick' }));
    expect(fakeLink.mock('sendJoystickHello')).toHaveBeenCalledWith('10.0.0.50', 'This PC');
    expect(screen.queryByRole('dialog', { name: 'Gaming PC' })).not.toBeInTheDocument();
  });

  it('offers a device switcher on the Files page when a device allows file access', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'pc1', deviceName: 'Office PC', deviceType: 'desktop' }), true);
      fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'pc2', deviceName: 'Home PC', deviceType: 'desktop' }), true);
    });
    await user.click(within(nav()).getByRole('button', { name: 'File Explorer' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'File Explorer' })).toBeInTheDocument();
    const switcher = await screen.findByRole('button', { name: 'Device to browse: Office PC' });
    await user.click(switcher);
    await user.click(within(screen.getByRole('listbox', { name: 'Device to browse' })).getByRole('option', { name: /Home PC/ }));
    expect(await screen.findByRole('button', { name: 'Device to browse: Home PC' })).toBeInTheDocument();
  });

  it('greets the joystick host by id and as Player when it has no address and this device no name', async () => {
    fakeLink.mock('getIdentity').mockResolvedValue({ ...LOCAL_IDENTITY, deviceName: '' });
    const user = userEvent.setup();
    render(<App />);
    act(() =>
      fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'pc1', deviceName: 'Gaming PC', deviceType: 'desktop', ipAddress: '' }), true),
    );
    await user.click(await screen.findByRole('button', { name: 'Gaming PC, Connected. Open controls' }));
    await user.click(await screen.findByRole('button', { name: 'Joystick' }));
    expect(fakeLink.mock('sendJoystickHello')).toHaveBeenCalledWith('pc1', 'Player');
    expect(await screen.findByRole('region', { name: 'joystick' })).toHaveTextContent('pc1');
  });

  describe('control surfaces opened from a PC panel', () => {
    const PC_CAPS = ['link.presenter', 'link.remotecontrol.signal', 'link.touchpad.request'];
    const openTool = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
      await user.click(await screen.findByRole('button', { name: 'Office PC, Connected. Open controls' }));
      await user.click(within(await screen.findByRole('group', { name: 'Tools' })).getByRole('button', { name }));
      expect(screen.queryByRole('dialog', { name: 'Office PC' })).not.toBeInTheDocument();
    };
    const renderWithPc = () => {
      render(<App />);
      act(() =>
        fakeLink.emit(
          'onDeviceConnected',
          makeConnected({ deviceId: 'pc1', deviceName: 'Office PC', deviceType: 'desktop', incomingCapabilities: PC_CAPS }),
          true,
        ),
      );
    };

    it('opens the presenter for the PC, and back stops presenting', async () => {
      const user = userEvent.setup();
      renderWithPc();
      await openTool(user, 'Presenter');
      expect(await screen.findByRole('region', { name: 'presenter' })).toHaveTextContent('pc1|desktop');
      act(() => {
        window.dispatchEvent(new Event('linkHardwareBack'));
      });
      expect(fakeLink.mock('sendPresenterStop')).toHaveBeenCalledWith('pc1');
      expect(screen.queryByRole('region', { name: 'presenter' })).not.toBeInTheDocument();
      expect(fakeLink.mock('minimizeApp')).not.toHaveBeenCalled();
    });

    it('opens the touchpad for the PC and closes it', async () => {
      const user = userEvent.setup();
      renderWithPc();
      await openTool(user, 'Remote input');
      expect(await screen.findByRole('region', { name: 'touchpad' })).toHaveTextContent('pc1');
      await user.click(screen.getByRole('button', { name: 'close touchpad' }));
      expect(fakeLink.mock('leaveInputGuest')).toHaveBeenCalled();
      expect(screen.queryByRole('region', { name: 'touchpad' })).not.toBeInTheDocument();
    });

    it('extends the PC screen onto the phone, or views its main screen', async () => {
      const user = userEvent.setup();
      renderWithPc();
      await openTool(user, 'Extend screen');
      expect(await screen.findByRole('region', { name: 'viewer' })).toHaveTextContent('pc1|Office PC|desktop|second');
      await user.click(screen.getByRole('button', { name: 'close viewer' }));
      await openTool(user, 'Remote control');
      const viewer = await screen.findByRole('region', { name: 'viewer' });
      expect(viewer).toHaveTextContent('pc1|Office PC|desktop');
      expect(viewer).not.toHaveTextContent('second');
    });
  });

  it('goes back to Connections on the back button, then minimizes', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(nav()).getByRole('button', { name: 'Tools' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tools' })).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('linkHardwareBack'));
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Connections' })).toBeInTheDocument();
    expect(fakeLink.mock('minimizeApp')).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('linkHardwareBack'));
    });
    expect(fakeLink.mock('minimizeApp')).toHaveBeenCalled();
  });

  it('declines an incoming pair request on back', async () => {
    render(<App />);
    await screen.findByRole('main');
    act(() => fakeLink.emit('onIncomingPairRequest', 'tab1', 'Tablet', 'phone', '246810', false));
    expect(await screen.findByText('246810')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('linkHardwareBack'));
    });
    expect(fakeLink.mock('rejectPairing')).toHaveBeenCalledWith('tab1', false);
    expect(screen.queryByText('246810')).not.toBeInTheDocument();
  });

  it('opens the Tools page when files are shared in from another app', async () => {
    fakeLink.mock('takePendingSharedFiles').mockResolvedValue(['content://photo.jpg']);
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Tools' })).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-current', 'page');
  });
});
