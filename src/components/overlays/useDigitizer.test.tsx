// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { fakeLink } from '../../test/fakeLink';
import { installPointerEvents } from '../../test/pointerEvents';
import { rotatedPenMapper, useDigitizer } from './useDigitizer';
import { sendOrReport, sendQuietly } from './sendInput';
import { toast } from '../../utils/toast';
import '../../i18n/en/tools';

installPointerEvents();
afterEach(() => vi.restoreAllMocks());

describe('rotatedPenMapper', () => {
  it('turns a touch on a sideways surface back into the target screen axes, for either side', () => {
    // A touch a quarter across and three quarters down a 200x100 surface.
    expect(rotatedPenMapper(false)(50, 75, 200, 100)).toEqual({ lx: 7500, ly: 7500 });
    expect(rotatedPenMapper(true)(50, 75, 200, 100)).toEqual({ lx: 7500, ly: 2500 });
    // Outside the surface is clamped to its edge.
    expect(rotatedPenMapper(false)(-10, 500, 200, 100)).toEqual({ lx: 10000, ly: 10000 });
  });
});

function Canvas({ enabled = true }: { enabled?: boolean }) {
  const { canvasRef, handlePenPointerDown, handlePenPointerMove, handlePenPointerUp } = useDigitizer({ deviceId: 'pc', enabled });
  return (
    <div
      ref={canvasRef}
      role="application"
      aria-label="canvas"
      onPointerDown={handlePenPointerDown}
      onPointerMove={handlePenPointerMove}
      onPointerUp={handlePenPointerUp}
    />
  );
}

describe('useDigitizer', () => {
  it('ignores moves and lifts without a press, and sends pen samples with their tool', () => {
    render(<Canvas />);
    const canvas = screen.getByRole('application');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const events = fakeLink.mock('sendDigitizerEvent');
    fireEvent.pointerMove(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(events).not.toHaveBeenCalled();

    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 20, pointerId: 1, pointerType: 'pen', pressure: 0.5 });
    fireEvent.pointerMove(canvas, { clientX: 30, clientY: 40, pointerId: 1, pointerType: 'pen', pressure: 0.5 });
    fireEvent.pointerUp(canvas, { clientX: 30, clientY: 40, pointerId: 1 });
    expect(events.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ x: 1000, y: 2000, touching: true, tool: 'Pen', pressure: 0.5 }),
      expect.objectContaining({ x: 3000, y: 4000, touching: true }),
      { x: 3000, y: 4000, touching: false, active: true },
    ]);
  });

  it('opens no session while disabled and ends the one it opened on unmount', () => {
    const session = fakeLink.mock('sendDigitizerSession');
    const { rerender, unmount } = render(<Canvas enabled={false} />);
    expect(session).not.toHaveBeenCalled();
    rerender(<Canvas />);
    unmount();
    expect(session.mock.calls.map((c) => c[1])).toEqual(['start', 'end']);
  });
});

describe('sendInput', () => {
  it('logs a failed stream sample but shows a failed button press', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const toastError = vi.spyOn(toast, 'error');
    sendQuietly(Promise.reject(new Error('dropped')));
    sendOrReport(Promise.reject(new Error('refused')));
    sendQuietly(undefined);
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringContaining('refused')));
    expect(warn).toHaveBeenCalledWith('Remote input failed:', 'dropped');
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
