// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import { installPointerEvents } from '../test/pointerEvents';
import { handleHardwareBack } from '../utils/backNav';

const platform = vi.hoisted(() => ({ android: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  IS_TV: false,
}));

import RemoteKeyboardOverlay from './RemoteKeyboardOverlay';
import { OpenerHarness, expectBackClosesTo, mockVisibleLayout } from './overlays/dialogTestUtils';

installPointerEvents();

beforeEach(() => {
  platform.android = false;
});

const sentKeys = () => fakeLink.mock('sendRemoteInput').mock.calls.map((c) => c[2] ?? `text:${c[1]}`);
const hiddenInput = () => screen.getByRole('textbox', { name: 'Text to type on the device', hidden: true });

describe('RemoteKeyboardOverlay on the desktop (TV target)', () => {
  it('opens as a dialog on the D-pad and sends the D-pad, system and media keys', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Keyboard' })).toBeInTheDocument();
    const surface = screen.getByRole('group', { name: 'Control surface' });
    expect(within(surface).getByRole('button', { name: 'D-pad' })).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['Up', 'Down', 'Left', 'Right', 'Select / OK', 'Back', 'Home', 'Menu', 'Play / Pause', 'Volume down', 'Volume up']) {
      await user.click(screen.getByRole('button', { name }));
    }
    expect(sentKeys()).toEqual([
      'DPAD_UP',
      'DPAD_DOWN',
      'DPAD_LEFT',
      'DPAD_RIGHT',
      'DPAD_CENTER',
      'BACK',
      'HOME',
      'MENU',
      'PLAY_PAUSE',
      'VOLUME_DOWN',
      'VOLUME_UP',
    ]);
    // No shared volume: a label instead of a slider.
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('swaps the arrows for a number pad that types digits', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Number pad' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Up' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '4' }));
    await user.click(screen.getByRole('button', { name: '0' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Enter' }));
    expect(sentKeys()).toEqual(['text:4', 'text:0', 'DELETE', 'ENTER']);
  });

  it('shows the media volume as a slider when the target shares it', () => {
    const onSetVolume = vi.fn();
    render(
      <RemoteKeyboardOverlay
        deviceId="tv"
        deviceName="TV"
        deviceType="tv"
        mediaVolume={{ name: 'media', description: 'Media', volume: 5, muted: false, maxVolume: 15 }}
        onSetVolume={onSetVolume}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('33%')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '10' } });
    expect(onSetVolume).toHaveBeenCalledWith('media', 10);
  });

  it('turns typed text, deletes, arrows and shortcuts from the keyboard field into remote input', () => {
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    const input = hiddenInput();
    // The field keeps one space so a Backspace on the soft keyboard still changes it.
    expect(input).toHaveValue(' ');
    fireEvent.change(input, { target: { value: ' hello' } });
    fireEvent.change(input, { target: { value: '' } });
    const presses: [string, { ctrlKey?: boolean; metaKey?: boolean }?][] = [
      ['a', { ctrlKey: true }],
      ['c', { ctrlKey: true }],
      ['V', { metaKey: true }],
      ['x', { ctrlKey: true }],
      ['ArrowUp'],
      ['ArrowDown'],
      ['ArrowLeft'],
      ['ArrowRight'],
      ['Enter'],
      ['Escape'],
      ['Tab'],
      ['z'],
    ];
    for (const [key, mods] of presses) fireEvent.keyDown(input, { key, ...mods });
    expect(sentKeys()).toEqual([
      'text:hello',
      'DELETE',
      'SELECT_ALL',
      'COPY',
      'PASTE',
      'CUT',
      'DPAD_UP',
      'DPAD_DOWN',
      'DPAD_LEFT',
      'DPAD_RIGHT',
      'ENTER',
      'BACK',
      'TAB',
    ]);
  });

  it('toggles the soft keyboard with the Keyboard button', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    const kb = screen.getByRole('button', { name: 'Keyboard' });
    await user.click(kb);
    expect(kb).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenInput()).toHaveFocus();
    await user.click(kb);
    expect(kb).toHaveAttribute('aria-pressed', 'false');
  });

  it('switches to the pen and sends absolute positions and pen actions', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Pen' }));
    expect(fakeLink.mock('sendDigitizerSession')).toHaveBeenCalledWith('tv', 'start', 10000, 10000);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(fakeLink.mock('sendDigitizerAction').mock.calls.map((c) => c[1])).toEqual(['undo', 'redo']);
    await user.click(screen.getByRole('button', { name: /next screen/i }));
    expect(fakeLink.mock('cycleTargetDisplay')).toHaveBeenCalledWith('tv');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Home' }));
    expect(sentKeys()).toEqual(['BACK', 'HOME']);
    const canvas = screen.getByRole('application', { name: /Drawing area/ });
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(canvas, { clientX: 25, clientY: 75, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 25, clientY: 75, pointerId: 1 });
    expect(fakeLink.mock('sendDigitizerEvent').mock.calls[0][1]).toMatchObject({ x: 2500, y: 7500, touching: true });
  });

  it('closes from the exit button and from the hardware back button', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    expect(handleHardwareBack()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens a phone target on the pen, without a D-pad', () => {
    render(<RemoteKeyboardOverlay deviceId="ph" deviceName="Phone" deviceType="phone" onClose={vi.fn()} />);
    const surface = screen.getByRole('group', { name: 'Control surface' });
    expect(within(surface).queryByRole('button', { name: 'D-pad' })).not.toBeInTheDocument();
    expect(within(surface).getByRole('button', { name: 'Pen' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('RemoteKeyboardOverlay on a phone', () => {
  beforeEach(() => {
    platform.android = true;
  });

  it('is a full-screen surface that can lay itself out sideways', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Remote Input' });
    expect(dialog).not.toHaveClass('landscape-overlay');
    await user.click(screen.getByRole('button', { name: 'Switch to landscape' }));
    expect(dialog).toHaveClass('landscape-overlay');
    // Sideways the D-pad keys are still there.
    expect(screen.getByRole('button', { name: 'Up' })).toBeInTheDocument();
  });

  it('drives the TV cursor from the touchpad and clicks from its buttons', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Touchpad' }));
    const pad = screen.getByRole('application');
    fireEvent.touchStart(pad, { touches: [{ clientX: 5, clientY: 5 }] });
    fireEvent.touchEnd(pad, { touches: [] });
    await user.click(screen.getByRole('button', { name: 'Left click' }));
    await user.click(screen.getByRole('button', { name: 'Middle click (press and hold on the TV)' }));
    await user.click(screen.getByRole('button', { name: 'Right click (Back on the TV)' }));
    expect(fakeLink.mock('sendMouseClick').mock.calls.map((c) => c[1])).toEqual(['left', 'left', 'middle', 'right']);
    await user.click(screen.getByRole('button', { name: 'Pen (the cursor jumps to the touched spot)' }));
    // Pen is a switch inside the touchpad on a phone, so the Touchpad tab stays lit.
    expect(screen.getByRole('button', { name: 'Touchpad' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Mouse (relative touchpad)' }));
    expect(screen.getByRole('application')).toBeInTheDocument();
  });

  it('lists the TV apps, launches one and pins favourites onto the D-pad', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    expect(fakeLink.mock('requestDeviceApps')).toHaveBeenCalledWith('tv');
    await user.click(screen.getByRole('button', { name: 'Apps' }));
    expect(screen.getByRole('status')).toHaveTextContent('Loading apps…');
    act(() =>
      fakeLink.emit('onDeviceAppsReceived', 'tv', [
        { package: 'com.video', label: 'video', icon: 'AAAA' },
        { package: 'com.music', label: 'Music' },
      ]),
    );
    // Apps for another device are ignored.
    act(() => fakeLink.emit('onDeviceAppsReceived', 'other', []));
    expect(screen.getByRole('status')).toHaveTextContent('2 apps');
    await user.click(screen.getByRole('button', { name: 'Open Music' }));
    expect(fakeLink.mock('launchDeviceApp')).toHaveBeenCalledWith('tv', 'com.music');
    const pin = screen.getByRole('button', { name: 'Add Music to favourites' });
    await user.click(pin);
    expect(screen.getByRole('button', { name: 'Remove Music from favourites' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(fakeLink.mock('requestDeviceApps')).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'D-pad' }));
    expect(screen.getByText('Favourite apps')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Music' }));
    expect(fakeLink.mock('launchDeviceApp')).toHaveBeenCalledTimes(2);
    expect(JSON.parse(localStorage.getItem('link-pinned-apps:tv') ?? '[]')).toEqual([{ package: 'com.music', label: 'Music' }]);
  });

  it('says so when the TV sends no apps', async () => {
    const user = userEvent.setup();
    render(<RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Apps' }));
    act(() => fakeLink.emit('onDeviceAppsReceived', 'tv', []));
    expect(screen.getByText(/No apps received/)).toBeInTheDocument();
  });

  it('opens a phone target on the touchpad', () => {
    render(<RemoteKeyboardOverlay deviceId="ph" deviceName="Phone" deviceType="phone" onClose={vi.fn()} />);
    expect(screen.getByRole('application')).toBeInTheDocument();
  });
});

describe('RemoteKeyboardOverlay keyboard and focus', () => {
  beforeEach(mockVisibleLayout);
  afterEach(() => vi.restoreAllMocks());

  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    render(
      <OpenerHarness
        label="Open"
        render={(onClose) => <RemoteKeyboardOverlay deviceId="tv" deviceName="TV" deviceType="tv" onClose={onClose} />}
      />,
    );
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);
    return opener;
  };

  it('keeps Escape and Tab typed in the keyboard field for the TV', async () => {
    const user = userEvent.setup();
    await open(user);
    act(() => hiddenInput().focus());
    await user.keyboard('{Escape}');
    await user.tab();
    expect(sentKeys()).toEqual(['BACK', 'TAB']);
    expect(hiddenInput()).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Keyboard' })).toBeInTheDocument();
  });

  it('on the desktop, Escape on a key closes the dialog and returns focus', async () => {
    const user = userEvent.setup();
    const opener = await open(user);
    expect(screen.getByRole('dialog', { name: 'Keyboard' })).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('on a phone, moves focus in, wraps Tab, closes on Escape and Back, and returns focus', async () => {
    platform.android = true;
    const user = userEvent.setup();
    const opener = await open(user);
    const first = screen.getByRole('button', { name: 'Switch to landscape' });
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Volume up' })).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    await user.click(opener);
    expectBackClosesTo(opener);
  });
});
