// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DeviceControlPanel from './DeviceControlPanel';
import { makePeer } from '../test/peers';
import { panelHandlers } from './deviceControl/panelTestProps';
import { fakeLink } from '../test/fakeLink';
import type { PeerDevice } from '../types/peer';

const platform = vi.hoisted(() => ({ tv: false }));
vi.mock('../utils/platform', () => ({
  IS_ANDROID: true,
  get IS_TV() {
    return platform.tv;
  },
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

function setup(device: Partial<PeerDevice>) {
  const handlers = panelHandlers();
  const peer = makePeer({ deviceId: 'pc-1', name: 'Office PC', deviceType: 'desktop', ...device });
  render(
    <DeviceControlPanel
      deviceId={peer.deviceId}
      device={peer}
      selectedSinks={[]}
      isMediaActive={false}
      mprisState={null}
      peerCommands={{}}
      {...handlers}
    />,
  );
  return handlers;
}

describe('DeviceControlPanel on a phone', () => {
  it('offers the phone-side tools for a PC and opens each', async () => {
    const h = setup({ incomingCapabilities: ['link.presenter', 'link.remotecontrol.signal', 'link.touchpad.request'] });
    const tools = screen.getByRole('group', { name: 'Tools' });
    expect(within(tools).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Extend screen', 'Joystick', 'Presenter', 'Remote control', 'Remote input',
    ]);
    const user = userEvent.setup();
    for (const name of ['Extend screen', 'Joystick', 'Presenter', 'Remote control', 'Remote input']) {
      await user.click(within(tools).getByRole('button', { name }));
    }
    expect(h.onShowSecondScreen).toHaveBeenCalledWith('pc-1');
    expect(h.onShowJoystick).toHaveBeenCalledWith('pc-1');
    expect(h.onShowPresenter).toHaveBeenCalledWith('pc-1');
    expect(h.onShowRemoteControl).toHaveBeenCalledWith('pc-1');
    // Remote input on a PC is the touchpad.
    expect(h.onShowTouchpad).toHaveBeenCalledWith('pc-1');
    expect(h.onShowRemoteInput).not.toHaveBeenCalled();
    // A phone has no drive mounting.
    expect(screen.queryByRole('switch', { name: 'Virtual drive' })).not.toBeInTheDocument();
    expect(fakeLink.mock('getDeviceMountConfig')).not.toHaveBeenCalled();
  });

  it('a TV only receives: no presenter, joystick or remote input from it', () => {
    platform.tv = true;
    try {
      setup({ incomingCapabilities: ['link.presenter', 'link.remotecontrol.signal', 'link.touchpad.request'] });
      const tools = screen.getByRole('group', { name: 'Tools' });
      expect(within(tools).getAllByRole('button').map((b) => b.textContent)).toEqual(['Extend screen', 'Remote control']);
    } finally {
      platform.tv = false;
    }
  });

  it('shows where an offline phone was last seen and opens Locate from it', async () => {
    const now = Date.now();
    localStorage.setItem(
      'link.lastLocation.p2',
      JSON.stringify({ latitude: 1, longitude: 2, accuracy: 30, time: now - 60_000, fresh: false, receivedAt: now }),
    );
    setup({ deviceId: 'p2', name: 'Old phone', deviceType: 'phone', connected: false });
    const lastSeen = screen.getByRole('button', { name: /Last seen .* Show on map/ });
    await userEvent.setup().click(lastSeen);
    expect(await screen.findByRole('dialog', { name: 'Locate Old phone' })).toBeInTheDocument();
  });
});
