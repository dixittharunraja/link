// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CustomSelect } from './CustomSelect';

const OPTIONS = [
  { value: 'pc', label: 'Desk PC', deviceType: 'desktop' },
  { value: 'phone', label: 'Pixel', deviceType: 'phone', sublabel: 'Android' },
  { value: 'tv', label: 'Living room', icon: <span data-testid="tv-icon" /> },
];

function Harness({ onChange = () => {}, disabled = false }: { onChange?: (v: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState('phone');
  return (
    <>
      <CustomSelect
        ariaLabel="Device"
        value={value}
        disabled={disabled}
        options={OPTIONS}
        onChange={(v) => {
          setValue(v);
          onChange(v);
        }}
      />
      <button type="button">outside</button>
    </>
  );
}

const trigger = () => screen.getByRole('button', { name: /^Device:/ });

describe('CustomSelect', () => {
  it('names the trigger with the current choice and opens a listbox focused on it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(trigger()).toHaveAccessibleName('Device: Pixel');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger());
    const list = screen.getByRole('listbox', { name: 'Device' });
    expect(trigger()).toHaveAttribute('aria-controls', list.id);
    expect(screen.getByRole('option', { name: /Pixel/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /Pixel/ })).toHaveFocus();
    expect(screen.getByText('Android')).toBeInTheDocument();
  });

  it('moves with arrows, Home and End, and chooses with Enter, returning focus to the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    trigger().focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /Living room/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /Living room/ })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('option', { name: /Desk PC/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('option', { name: /Desk PC/ })).toHaveFocus();
    await user.keyboard('{End}{Enter}');
    expect(onChange).toHaveBeenCalledWith('tv');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(trigger()).toHaveAccessibleName('Device: Living room');
    expect(trigger()).toHaveFocus();
  });

  it('chooses with Space and with a click', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.keyboard('{ArrowUp} ');
    expect(onChange).toHaveBeenLastCalledWith('pc');
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: /Pixel/ }));
    expect(onChange).toHaveBeenLastCalledWith('phone');
  });

  it('closes on Escape and Tab with focus back on the trigger, and on a click outside', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not open while disabled', async () => {
    const user = userEvent.setup();
    render(<Harness disabled />);
    await user.click(trigger());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows the placeholder when nothing matches the value', () => {
    render(<CustomSelect value="" onChange={() => {}} options={OPTIONS} placeholder="Pick one" />);
    expect(screen.getByRole('button', { name: 'Pick one' })).toHaveAttribute('aria-haspopup', 'listbox');
  });
});
