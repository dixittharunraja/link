// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToolModalHeader } from './ToolModalHeader';

describe('ToolModalHeader', () => {
  it('shows the title as a heading, with the full text as a tooltip for when it is cut short', () => {
    render(<ToolModalHeader title="Walkie Talkie" onClose={() => {}} />);
    const heading = screen.getByRole('heading', { level: 2, name: 'Walkie Talkie' });
    expect(heading).toHaveAttribute('title', 'Walkie Talkie');
  });

  it('names the surrounding dialog through titleId', () => {
    render(
      <div role="dialog" aria-labelledby="tool-title">
        <ToolModalHeader title="Audio Sink" titleId="tool-title" onClose={() => {}} />
      </div>,
    );
    expect(screen.getByRole('dialog', { name: 'Audio Sink' })).toBeInTheDocument();
  });

  it('closes from its close button, by mouse or keyboard', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ToolModalHeader title="Presenter" onClose={onClose} />);
    const close = screen.getByRole('button', { name: 'Close' });

    await user.click(close);
    close.focus();
    await user.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
