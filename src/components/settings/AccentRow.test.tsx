// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccentRow } from './AccentRow';
import { initAccent } from '../../hooks/useAccent';
import '../../i18n/en/settings';

const root = document.documentElement;

afterEach(() => {
  localStorage.clear();
  root.removeAttribute('data-accent');
  root.style.removeProperty('--accent-hue');
});

// The slider and Reset are tucked behind Change.
function renderOpen() {
  render(<AccentRow />);
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
}

describe('AccentRow', () => {
  it('keeps the slider hidden until Change is pressed, and Done hides it again', async () => {
    const user = userEvent.setup();
    render(<AccentRow />);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    const change = screen.getByRole('button', { name: 'Change' });
    expect(change).toHaveAttribute('aria-expanded', 'false');
    await user.click(change);
    expect(screen.getByRole('slider', { name: 'Accent colour' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('starts on the default blue, which needs no attribute, with Reset greyed out', () => {
    renderOpen();
    expect(screen.getByRole('slider', { name: 'Accent colour' })).toHaveAttribute('aria-valuetext', 'Blue (default)');
    expect(screen.getByRole('button', { name: 'Reset accent colour to blue' })).toBeDisabled();
    expect(root).not.toHaveAttribute('data-accent');
  });

  it('slides to any hue, live, names it for screen readers, and remembers it', () => {
    renderOpen();
    const slider = screen.getByRole('slider', { name: 'Accent colour' });
    fireEvent.change(slider, { target: { value: '30' } });
    expect(root).toHaveAttribute('data-accent', 'hue');
    expect(root.style.getPropertyValue('--accent-hue')).toBe('30');
    expect(slider).toHaveAttribute('aria-valuetext', 'Orange');
    expect(localStorage.getItem('link-accent')).toBe('30');
  });

  it('Reset goes back to the exact blue', async () => {
    localStorage.setItem('link-accent', '300');
    renderOpen();
    const reset = screen.getByRole('button', { name: 'Reset accent colour to blue' });
    // An icon: the name is in its label and tooltip, with no text on the button.
    expect(reset).toHaveTextContent('');
    expect(reset).toHaveAttribute('title', 'Reset accent colour to blue');
    await userEvent.setup().click(reset);
    expect(root).not.toHaveAttribute('data-accent');
    expect(root.style.getPropertyValue('--accent-hue')).toBe('');
    expect(localStorage.getItem('link-accent')).toBe('blue');
    expect(reset).toBeDisabled();
  });

  it('applies the saved hue at startup and ignores nonsense', () => {
    localStorage.setItem('link-accent', '120');
    initAccent();
    expect(root.style.getPropertyValue('--accent-hue')).toBe('120');

    localStorage.setItem('link-accent', 'chartreuse');
    initAccent();
    expect(root).not.toHaveAttribute('data-accent');
  });
});
