// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../../test/fakeLink';
import { toast } from '../../utils/toast';
import { DEFAULT_ACTIVE_MODES, DEFAULT_CUSTOM_LAYOUT, type CustomPreset } from '../../types/joystick';
import { clampScale, cssVars, movePlacement, rawDeltaToVisual, setTransformDelta, splitClusterPatch, SCALE_MAX, SCALE_MIN } from './geometry';
import { initialPresetRowState, presetRowReducer } from './PresetList';
import { connectionReducer, disconnectText, helloErrorText, initialConnection } from './useJoystickConnection';
import { useJoystickSession } from './useJoystickSession';
import { DriverAlert } from './DriverAlert';

const PRESET: CustomPreset = {
  id: 'p1',
  name: 'My pad',
  dpadMode: 'combined',
  faceMode: 'combined',
  modes: { ...DEFAULT_ACTIVE_MODES },
  positions: DEFAULT_CUSTOM_LAYOUT,
};

afterEach(() => {
  setTransformDelta((dx, dy) => ({ dx: dy, dy: -dx }));
  vi.useRealTimers();
});

describe('joystick geometry', () => {
  it('maps raw deltas through the current orientation', () => {
    expect(rawDeltaToVisual(10, 0)).toEqual({ x: 0, y: -10 });
    setTransformDelta((dx, dy) => ({ dx: -dy, dy: dx }));
    expect(rawDeltaToVisual(10, 0)).toEqual({ x: -0, y: 10 });
  });

  it('keeps a moved control on screen', () => {
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    const base = { x: 50, y: 50, sx: 1, sy: 1 };
    expect(movePlacement(base, 80, 40)).toEqual({ x: 60, y: 60, sx: 1, sy: 1 });
    expect(movePlacement(base, 10000, -10000)).toEqual({ x: 97, y: 5, sx: 1, sy: 1 });
    expect(movePlacement(base, -10000, 10000)).toEqual({ x: 3, y: 95, sx: 1, sy: 1 });
  });

  it('clamps scales and passes CSS variables through', () => {
    expect(clampScale(0)).toBe(SCALE_MIN);
    expect(clampScale(9)).toBe(SCALE_MAX);
    expect(clampScale(1.5)).toBe(1.5);
    expect(cssVars({ '--jo-x': '5%' })).toEqual({ '--jo-x': '5%' });
  });

  it('fans a split cluster out around where the block was', () => {
    const dpad = splitClusterPatch(PRESET, 'dpad');
    expect(dpad.dpadMode).toBe('separate');
    const { dpadUp, dpadDown, dpadLeft, dpadRight } = dpad.positions!;
    expect(dpadUp.y).toBeLessThan(DEFAULT_CUSTOM_LAYOUT.dpad.y);
    expect(dpadDown.y).toBeGreaterThan(DEFAULT_CUSTOM_LAYOUT.dpad.y);
    expect(dpadLeft.x).toBeLessThan(DEFAULT_CUSTOM_LAYOUT.dpad.x);
    expect(dpadRight.x).toBeGreaterThan(DEFAULT_CUSTOM_LAYOUT.dpad.x);
    const face = splitClusterPatch(PRESET, 'face');
    expect(face.faceMode).toBe('separate');
    expect(face.positions!.faceY.y).toBeLessThan(face.positions!.faceA.y);
    expect(face.positions!.faceX.x).toBeLessThan(face.positions!.faceB.x);
    // The combined block's own position is kept, so combining again restores it.
    expect(face.positions!.face).toEqual(DEFAULT_CUSTOM_LAYOUT.face);
  });
});

describe('presetRowReducer', () => {
  it('tracks one rename and one armed delete at a time', () => {
    let s = presetRowReducer(initialPresetRowState, { type: 'startRename', id: 'p1', name: 'My pad' });
    expect(s).toMatchObject({ renamingId: 'p1', renameValue: 'My pad' });
    s = presetRowReducer(s, { type: 'editName', value: 'Racing' });
    expect(s.renameValue).toBe('Racing');
    s = presetRowReducer(s, { type: 'endRename' });
    expect(s.renamingId).toBeNull();
    s = presetRowReducer(s, { type: 'armDelete', id: 'p1' });
    s = presetRowReducer(s, { type: 'armDelete', id: 'p2' });
    expect(s.confirmDeleteId).toBe('p2');
    expect(presetRowReducer(s, { type: 'disarmDelete' }).confirmDeleteId).toBeNull();
  });
});

describe('connectionReducer', () => {
  const connecting = connectionReducer({ ...initialConnection, error: 'old' }, { type: 'connect', host: '10.0.0.2' });

  it('starts a fresh attempt, waits for the PIN, and opens on acceptance', () => {
    expect(connecting).toEqual({ activeHost: '10.0.0.2', connecting: true, phase: 'connecting', pin: null, error: null });
    const pin = connectionReducer(connecting, { type: 'pinRequired', pin: '8080' });
    expect(pin).toMatchObject({ phase: 'waiting-pin', pin: '8080' });
    expect(connectionReducer(pin, { type: 'accepted' })).toMatchObject({ activeHost: '10.0.0.2', connecting: false, pin: null, phase: 'connecting' });
  });

  it('ends with a reason, or quietly when the user leaves', () => {
    expect(connectionReducer(connecting, { type: 'failed', error: 'why' })).toMatchObject({ activeHost: null, connecting: false, error: 'why' });
    expect(connectionReducer(connecting, { type: 'left' })).toMatchObject({ activeHost: null, connecting: false, error: null });
  });

  it('ignores a late failure for a host the user already left', () => {
    const left = connectionReducer(connecting, { type: 'left' });
    expect(connectionReducer(left, { type: 'failed', host: '10.0.0.2', error: 'late' })).toBe(left);
    expect(connectionReducer(connecting, { type: 'failed', host: '10.0.0.2', error: 'now' }).error).toBe('now');
  });

  it('words every refusal and disconnect reason', () => {
    expect(helloErrorText('rejected by host')).toBe('Rejected by host');
    expect(helloErrorText('weird')).toBe('Failed to connect — try again.');
    expect(disconnectText('connection_lost')).toMatch(/^Lost connection to the host/);
  });
});

describe('useJoystickSession', () => {
  const options = { host: '10.0.0.9', haptics: false, editing: false, onClose: vi.fn(), onDisconnected: vi.fn() };

  it('drops failed sends, vibrations and immersive toggles instead of leaving them unhandled', async () => {
    vi.useFakeTimers();
    fakeLink.mock('sendJoystickState').mockRejectedValue('unreachable');
    fakeLink.mock('vibrate').mockRejectedValue('no motor');
    fakeLink.mock('setImmersiveMode').mockRejectedValue('no window');
    const { result, rerender, unmount } = renderHook((props) => useJoystickSession(props), { initialProps: { ...options, haptics: true } });
    act(() => result.current.button(1, true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40);
    });
    expect(fakeLink.mock('sendJoystickState')).toHaveBeenLastCalledWith('10.0.0.9', 0, 0, 0, 0, 0, 0, 1);
    expect(fakeLink.mock('vibrate')).toHaveBeenCalledWith(60, 15);
    rerender({ ...options, haptics: false });
    act(() => result.current.button(1, false));
    expect(fakeLink.mock('vibrate')).toHaveBeenCalledTimes(1);
    unmount();
    expect(fakeLink.mock('setImmersiveMode')).toHaveBeenLastCalledWith(false);
  });

  it('releases everything when editing starts', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook((props) => useJoystickSession(props), { initialProps: options });
    act(() => {
      result.current.button(256, true);
      result.current.set({ lx: 500, lt: 255 });
    });
    rerender({ ...options, editing: true });
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(fakeLink.mock('sendJoystickState')).toHaveBeenLastCalledWith('10.0.0.9', 0, 0, 0, 0, 0, 0, 0);
  });
});

describe('DriverAlert on a phone', () => {
  it('explains that Shizuku is not running and asks it for permission', async () => {
    const user = userEvent.setup();
    render(<DriverAlert isMobile driverError="shizuku_not_running" checking={false} onVerify={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Gamepad permission required');
    expect(screen.getByRole('alert')).toHaveTextContent(/Shizuku is not running/);
    await user.click(screen.getByRole('button', { name: 'Grant via Shizuku' }));
    expect(fakeLink.mock('requestShizukuPermission')).toHaveBeenCalled();
  });

  it('shows a refused permission request', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('requestShizukuPermission').mockRejectedValueOnce('not installed');
    const onVerify = vi.fn();
    render(<DriverAlert isMobile driverError={null} checking={false} onVerify={onVerify} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Shizuku permission is required/);
    await user.click(screen.getByRole('button', { name: 'Grant via Shizuku' }));
    expect(toastError).toHaveBeenCalledWith('Could not ask Shizuku for permission: not installed');
    await user.click(screen.getByRole('button', { name: 'Verify status' }));
    expect(onVerify).toHaveBeenCalled();
    toastError.mockRestore();
  });

  it('disables Verify while a check runs', () => {
    render(<DriverAlert isMobile={false} driverError={null} checking onVerify={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Verifying/ })).toBeDisabled();
  });
});
