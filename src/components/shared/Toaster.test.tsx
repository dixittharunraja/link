// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Toaster from './Toaster';
import { dismissToast, getToasts, toast } from '../../utils/toast';

afterEach(() => {
  getToasts().forEach((i) => dismissToast(i.id));
  vi.useRealTimers();
});

describe('Toaster', () => {
  it('announces errors assertively and other notices politely', () => {
    render(<Toaster />);
    act(() => {
      toast.error('Save failed');
      toast.success('Saved');
    });
    expect(within(screen.getByRole('alert')).getByText('Save failed')).toBeInTheDocument();
    expect(within(screen.getByRole('status')).getByText('Saved')).toBeInTheDocument();
    expect(within(screen.getByRole('status')).queryByText('Save failed')).not.toBeInTheDocument();
  });

  it('removes a notice when its dismiss button is pressed, without moving focus there first', async () => {
    const user = userEvent.setup();
    render(<Toaster />);
    act(() => {
      toast.info('Heads up');
    });
    expect(screen.getByText('Heads up')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Heads up')).not.toBeInTheDocument();
  });

  it('clears a notice when its timer runs out', () => {
    vi.useFakeTimers();
    render(<Toaster />);
    act(() => {
      toast.info('Brief');
    });
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.queryByText('Brief')).not.toBeInTheDocument();
  });
});
