// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import JoystickOverlay from './JoystickOverlay';
import { DEFAULT_ACTIVE_MODES, DEFAULT_CUSTOM_LAYOUT, type ActiveModes, type CustomPreset } from '../types/joystick';
import { fakeLink } from '../test/fakeLink';
import { handleHardwareBack } from '../utils/backNav';

// Button bits from the overlay (they mirror the BUTTONS table in gamepad.rs).
const BTN = { DPadUp: 1, DPadDown: 2, DPadLeft: 4, DPadRight: 8, Start: 16, Back: 32, LB: 64, RB: 128, A: 256, B: 512, X: 1024, Y: 2048, LS: 4096, RS: 8192 };

const PRESET: CustomPreset = {
  id: 'p1',
  name: 'My pad',
  dpadMode: 'combined',
  faceMode: 'combined',
  modes: { ...DEFAULT_ACTIVE_MODES },
  positions: DEFAULT_CUSTOM_LAYOUT,
};

type Props = React.ComponentProps<typeof JoystickOverlay>;

function renderPad(over: Partial<Props> = {}) {
  const props: Props = {
    host: '10.0.0.2',
    skin: 'xbox',
    onSkinChange: vi.fn(),
    haptics: false,
    onHapticsChange: vi.fn(),
    turbo: { buttons: 0, speed: 'normal' },
    onTurboChange: vi.fn(),
    layout: 'classic',
    onLayoutChange: vi.fn(),
    modes: { ...DEFAULT_ACTIVE_MODES },
    onModesChange: vi.fn(),
    customPresets: [],
    onCreatePreset: vi.fn(),
    onDeletePreset: vi.fn(),
    onRenamePreset: vi.fn(),
    onUpdatePreset: vi.fn(),
    onClose: vi.fn(),
    onDisconnected: vi.fn(),
    ...over,
  };
  const view = render(<JoystickOverlay {...props} />);
  return { props, view };
}

/** The state sent most recently: [lx, ly, rx, ry, lt, rt, buttons]. */
function lastState(): number[] {
  act(() => {
    vi.advanceTimersByTime(20);
  });
  const call = fakeLink.mock('sendJoystickState').mock.lastCall;
  if (!call) throw new Error('no state sent');
  return call.slice(1, 8) as number[];
}

const press = (el: Element) => fireEvent.touchStart(el, { changedTouches: [{ identifier: 9, clientX: 0, clientY: 0 }] });
const release = (el: Element) => fireEvent.touchEnd(el, { changedTouches: [{ identifier: 9, clientX: 0, clientY: 0 }] });
const windowTouch = (type: 'touchMove' | 'touchEnd', id: number, x: number, y: number) =>
  act(() => {
    fireEvent[type](window, { changedTouches: [{ identifier: id, clientX: x, clientY: y }] });
  });

beforeEach(() => vi.useFakeTimers());
// user-event waits on real timeouts; the overlay's send loop and watchdog are intervals, so only those are faked.
function userEventTimers() {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
}
afterEach(() => vi.useRealTimers());

describe('JoystickOverlay input mapping', () => {
  it('is a named gamepad surface that sends an idle state at once and goes immersive', () => {
    renderPad();
    expect(screen.getByRole('application', { name: 'Joystick' })).toBeInTheDocument();
    expect(fakeLink.mock('setImmersiveMode')).toHaveBeenCalledWith(true);
    expect(lastState()).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(fakeLink.mock('sendJoystickState').mock.lastCall?.[0]).toBe('10.0.0.2');
  });

  it('sets and clears the bit of each face, D-pad, shoulder and system button', () => {
    renderPad();
    const cases: [string, number][] = [
      ['A', BTN.A],
      ['B', BTN.B],
      ['X', BTN.X],
      ['Y', BTN.Y],
      ['▲', BTN.DPadUp],
      ['▼', BTN.DPadDown],
      ['◀', BTN.DPadLeft],
      ['▶', BTN.DPadRight],
      ['LB', BTN.LB],
      ['RB', BTN.RB],
      ['START', BTN.Start],
      ['SELECT', BTN.Back],
    ];
    for (const [label, bit] of cases) {
      const el = screen.getByText(label);
      press(el);
      expect(lastState()[6]).toBe(bit);
      release(el);
      expect(lastState()[6]).toBe(0);
    }
  });

  it('combines buttons held together and repeats an unchanged state as a heartbeat', () => {
    renderPad();
    press(screen.getByText('A'));
    press(screen.getByText('B'));
    expect(lastState()[6]).toBe(BTN.A | BTN.B);
    const send = fakeLink.mock('sendJoystickState');
    send.mockClear();
    act(() => {
      vi.advanceTimersByTime(110);
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends a full trigger value while a tap trigger is held', () => {
    renderPad();
    const lt = screen.getByText('LT');
    press(lt);
    expect(lastState()[4]).toBe(255);
    release(lt);
    expect(lastState()[4]).toBe(0);
    press(screen.getByText('RT'));
    expect(lastState()[5]).toBe(255);
  });

  it('uses shape labels for the other skin', () => {
    renderPad({ skin: 'ps' });
    for (const glyph of ['✕', '○', '□', '△']) expect(screen.getByText(glyph)).toBeInTheDocument();
  });

  it('moves the left stick with the thumb, inverting Y, and centres it on release', () => {
    renderPad();
    const stick = screen.getByText('LS').parentElement as HTMLElement;
    fireEvent.touchStart(stick, { changedTouches: [{ identifier: 1, clientX: 0, clientY: 0 }] });
    // In landscape-primary a raw +X drag reads as visual "up", and up is positive Y on the wire.
    windowTouch('touchMove', 1, 200, 0);
    const [lx, ly] = lastState();
    expect(lx).toBe(0);
    expect(ly).toBe(1000);
    // Another finger's moves are ignored.
    windowTouch('touchMove', 2, 0, 200);
    expect(lastState()[1]).toBe(1000);
    windowTouch('touchEnd', 1, 200, 0);
    expect(lastState().slice(0, 2)).toEqual([0, 0]);
  });

  it('clicks a stick on a quick tap and holds it while pressed still', () => {
    renderPad();
    const stick = screen.getByText('RS').parentElement as HTMLElement;
    fireEvent.touchStart(stick, { changedTouches: [{ identifier: 3, clientX: 0, clientY: 0 }] });
    windowTouch('touchEnd', 3, 0, 0);
    expect(lastState()[6]).toBe(BTN.RS);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(lastState()[6]).toBe(0);
    fireEvent.touchStart(stick, { changedTouches: [{ identifier: 4, clientX: 0, clientY: 0 }] });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(lastState()[6]).toBe(BTN.RS);
    windowTouch('touchEnd', 4, 0, 0);
    expect(lastState()[6]).toBe(0);
  });

  it('turns pedal triggers into an analog value from the drag', () => {
    renderPad({ modes: { ...DEFAULT_ACTIVE_MODES, ltMode: 'pull', rtMode: 'push' } });
    const lt = screen.getByText('LT').parentElement as HTMLElement;
    fireEvent.touchStart(lt, { changedTouches: [{ identifier: 5, clientX: 100, clientY: 100 }] });
    // Visual "down" is raw -X under the rotation; pull grows with it.
    windowTouch('touchMove', 5, -1000, 100);
    expect(lastState()[4]).toBe(255);
    windowTouch('touchEnd', 5, 0, 0);
    expect(lastState()[4]).toBe(0);
    const rt = screen.getByText('RT').parentElement as HTMLElement;
    fireEvent.touchStart(rt, { changedTouches: [{ identifier: 6, clientX: 100, clientY: 100 }] });
    windowTouch('touchMove', 6, -1000, 100);
    // Push runs the other way, so the same drag gives nothing.
    expect(lastState()[5]).toBe(0);
    windowTouch('touchMove', 6, 1000, 100);
    expect(lastState()[5]).toBe(255);
  });

  it('steers with the wheel in the driving layout', () => {
    const modes: ActiveModes = { ...DEFAULT_ACTIVE_MODES, lsMode: 'steer' };
    renderPad({ layout: 'driving', modes });
    const wheel = screen.getByText('STEER').previousElementSibling as HTMLElement;
    wheel.getBoundingClientRect = () => ({ left: -100, top: -100, width: 200, height: 200, right: 100, bottom: 100, x: -100, y: -100, toJSON: () => ({}) });
    fireEvent.touchStart(wheel, { changedTouches: [{ identifier: 7, clientX: 0, clientY: -80 }] });
    windowTouch('touchMove', 7, 80, 0);
    const lx = lastState()[0];
    expect(Math.abs(lx)).toBeGreaterThan(0);
    windowTouch('touchEnd', 7, 0, 0);
    expect(lastState()[0]).toBe(0);
  });
});

describe('JoystickOverlay session', () => {
  beforeEach(userEventTimers);
  it('closes from Exit and from the hardware back button', async () => {
    const user = userEvent.setup();
    const { props } = renderPad();
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    expect(handleHardwareBack()).toBe(true);
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it('reports a forced disconnect once', () => {
    const { props } = renderPad();
    act(() => fakeLink.emit('onJoystickForcedDisconnect', 'kicked'));
    act(() => fakeLink.emit('onJoystickForcedDisconnect', 'again'));
    expect(props.onDisconnected).toHaveBeenCalledTimes(1);
    expect(props.onDisconnected).toHaveBeenCalledWith('kicked');
  });

  it('reports a lost connection when pings stop, but not while they keep coming', () => {
    const { props } = renderPad();
    for (let i = 0; i < 15; i++) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      act(() => fakeLink.emit('onJoystickPing'));
    }
    expect(props.onDisconnected).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(14000);
    });
    expect(props.onDisconnected).toHaveBeenCalledWith('connection_lost');
  });
});

describe('Joystick settings', () => {
  beforeEach(userEventTimers);
  async function openSettings(over: Partial<Props> = {}) {
    const user = userEvent.setup();
    const result = renderPad(over);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Joystick settings' });
    return { user, dialog, ...result };
  }

  it('changes skin, haptics, layout and trigger and stick modes', async () => {
    const { user, dialog, props } = await openSettings();
    const d = within(dialog);
    await user.click(d.getByRole('button', { name: 'PlayStation' }));
    expect(props.onSkinChange).toHaveBeenCalledWith('ps');
    await user.click(d.getByRole('button', { name: 'On' }));
    expect(props.onHapticsChange).toHaveBeenCalledWith(true);
    await user.click(d.getByRole('button', { name: 'Driving' }));
    expect(props.onLayoutChange).toHaveBeenCalledWith('driving');
    await user.click(d.getAllByRole('button', { name: 'Pull' })[0]);
    await user.click(d.getAllByRole('button', { name: 'Push' })[1]);
    await user.click(d.getByRole('button', { name: 'Steer' }));
    expect(props.onModesChange).toHaveBeenCalledWith({ ltMode: 'pull' });
    expect(props.onModesChange).toHaveBeenCalledWith({ rtMode: 'push' });
    expect(props.onModesChange).toHaveBeenCalledWith({ lsMode: 'steer' });
    fireEvent.change(d.getByRole('slider', { name: /^RS feel/ }), { target: { value: '80' } });
    expect(props.onModesChange).toHaveBeenCalledWith({ rsSensitivity: 80 });
    await user.click(d.getByRole('button', { name: '+ New preset' }));
    expect(props.onCreatePreset).toHaveBeenCalled();
  });

  it('sets buttons to turbo and marks them on the pad', async () => {
    const { user, dialog, props, view } = await openSettings({ turbo: { buttons: BTN.A, speed: 'normal' } });
    const turbo = within(within(dialog).getByRole('group', { name: 'Turbo' }));
    expect(turbo.getByRole('button', { name: 'A' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(turbo.getByRole('button', { name: 'RB' }));
    expect(props.onTurboChange).toHaveBeenCalledWith({ buttons: BTN.A | BTN.RB, speed: 'normal' });
    await user.click(within(dialog).getByRole('button', { name: 'Fast' }));
    expect(props.onTurboChange).toHaveBeenCalledWith({ buttons: BTN.A, speed: 'fast' });
    expect(view.container.querySelectorAll('.jo-turbo-badge')).toHaveLength(1);
  });

  it('shows sensitivity rows for pedal triggers and the wheel', async () => {
    const { dialog, props } = await openSettings({ modes: { ...DEFAULT_ACTIVE_MODES, ltMode: 'pull', rtMode: 'push', lsMode: 'steer' } });
    const d = within(dialog);
    fireEvent.change(d.getByRole('slider', { name: 'LT feel' }), { target: { value: '10' } });
    fireEvent.change(d.getByRole('slider', { name: 'RT feel' }), { target: { value: '20' } });
    fireEvent.change(d.getByRole('slider', { name: 'LS feel' }), { target: { value: '30' } });
    expect(props.onModesChange).toHaveBeenCalledWith({ ltSensitivity: 10 });
    expect(props.onModesChange).toHaveBeenCalledWith({ rtSensitivity: 20 });
    expect(props.onModesChange).toHaveBeenCalledWith({ steeringSensitivity: 30 });
  });

  it('renames a preset with Enter and deletes one only after confirming', async () => {
    const { user, dialog, props } = await openSettings({ customPresets: [PRESET] });
    const d = within(dialog);
    await user.click(d.getByRole('button', { name: 'Rename My pad' }));
    const box = d.getByRole('textbox', { name: 'Preset name' });
    await user.clear(box);
    await user.type(box, ' Racing {Enter}');
    expect(props.onRenamePreset).toHaveBeenCalledWith('p1', 'Racing');

    await user.click(d.getByRole('button', { name: 'Delete My pad' }));
    expect(d.getByRole('alert')).toHaveTextContent('Delete "My pad"?');
    await user.click(d.getByRole('button', { name: 'Cancel' }));
    expect(props.onDeletePreset).not.toHaveBeenCalled();
    await user.click(d.getByRole('button', { name: 'Delete My pad' }));
    await user.click(d.getByRole('button', { name: 'Confirm delete' }));
    expect(props.onDeletePreset).toHaveBeenCalledWith('p1');
  });

  it('closes with its Close button and with Escape, leaving the gamepad open', async () => {
    const { user, props } = await openSettings();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('Custom presets', () => {
  beforeEach(userEventTimers);
  it('lays controls out from the preset and splits and combines clusters', async () => {
    const user = userEvent.setup();
    const { props } = renderPad({ layout: 'p1', customPresets: [PRESET] });
    press(screen.getByText('A'));
    expect(lastState()[6]).toBe(BTN.A);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const d = within(screen.getByRole('dialog'));
    expect(d.getByText('Controls (applies to "My pad")')).toBeInTheDocument();
    await user.click(d.getAllByRole('button', { name: 'Separate' })[0]);
    const dpadPatch = vi.mocked(props.onUpdatePreset).mock.lastCall?.[1];
    expect(dpadPatch?.dpadMode).toBe('separate');
    expect(Object.keys(dpadPatch?.positions ?? {})).toEqual(expect.arrayContaining(['dpadUp', 'dpadDown', 'dpadLeft', 'dpadRight']));
    await user.click(d.getAllByRole('button', { name: 'Separate' })[1]);
    expect(vi.mocked(props.onUpdatePreset).mock.lastCall?.[1].faceMode).toBe('separate');
    await user.click(d.getAllByRole('button', { name: 'Combined' })[0]);
    expect(props.onUpdatePreset).toHaveBeenLastCalledWith('p1', { dpadMode: 'combined' });
    await user.click(d.getAllByRole('button', { name: 'Combined' })[1]);
    expect(props.onUpdatePreset).toHaveBeenLastCalledWith('p1', { faceMode: 'combined' });
    await user.click(d.getByRole('button', { name: 'Reset positions' }));
    expect(props.onUpdatePreset).toHaveBeenLastCalledWith('p1', { positions: DEFAULT_CUSTOM_LAYOUT, dpadMode: 'combined', faceMode: 'combined' });
  });

  it('renders separate D-pad and face pieces', () => {
    renderPad({ layout: 'p1', customPresets: [{ ...PRESET, dpadMode: 'separate', faceMode: 'separate' }] });
    press(screen.getByText('◀'));
    press(screen.getByText('Y'));
    expect(lastState()[6]).toBe(BTN.DPadLeft | BTN.Y);
  });

  it('edits a layout: dragging a control moves it and the handle resizes it', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    const { props } = renderPad({ layout: 'p1', customPresets: [PRESET] });
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: 'Edit layout of My pad' }));
    expect(props.onLayoutChange).toHaveBeenCalledWith('p1');
    expect(screen.getByText(/Drag to move/)).toBeInTheDocument();

    // In edit mode a control is a drag handle for its own position.
    const wrapper = screen.getByText('LB').closest('.jo-place') as HTMLElement;
    fireEvent.touchStart(wrapper, { changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(wrapper, { changedTouches: [{ identifier: 1, clientX: 100, clientY: 180 }] });
    const moved = vi.mocked(props.onUpdatePreset).mock.lastCall?.[1].positions?.lb;
    // Raw +Y is visual +X under the rotation: 80 px of an 800 px wide play area is 10%.
    expect(moved?.x).toBeCloseTo(DEFAULT_CUSTOM_LAYOUT.lb.x + 10);
    fireEvent.touchEnd(wrapper, { changedTouches: [{ identifier: 1, clientX: 0, clientY: 0 }] });

    const handle = within(wrapper).getByText('⤢');
    wrapper.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.touchStart(handle, { changedTouches: [{ identifier: 2, clientX: 100, clientY: 50 }] });
    fireEvent.touchMove(handle, { changedTouches: [{ identifier: 2, clientX: 100, clientY: 100 }] });
    const resized = vi.mocked(props.onUpdatePreset).mock.lastCall?.[1].positions?.lb;
    expect(resized?.sx).toBeGreaterThan(1);
    fireEvent.touchEnd(handle, { changedTouches: [{ identifier: 2, clientX: 0, clientY: 0 }] });

    // A uniform control (the face block) scales evenly from its centre.
    const face = screen.getByText('A').closest('.jo-place') as HTMLElement;
    face.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const faceHandle = within(face).getByText('⤢');
    fireEvent.touchStart(faceHandle, { changedTouches: [{ identifier: 3, clientX: 100, clientY: 50 }] });
    fireEvent.touchMove(faceHandle, { changedTouches: [{ identifier: 3, clientX: 150, clientY: 50 }] });
    const scaled = vi.mocked(props.onUpdatePreset).mock.lastCall?.[1].positions?.face;
    expect(scaled?.sx).toBeCloseTo(2);
    expect(scaled?.sy).toBeCloseTo(2);

    await user.click(screen.getByRole('button', { name: 'Done editing' }));
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });
});
