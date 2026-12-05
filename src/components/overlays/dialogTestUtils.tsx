import React, { useState } from 'react';
import { expect, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { handleHardwareBack } from '../../utils/backNav';

/**
 * jsdom lays nothing out, so every element reports no client rects and useDialogFocus would count each
 * control as hidden. Call in a beforeEach: everything is treated as visible until vi.restoreAllMocks.
 */
export function mockVisibleLayout(): void {
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => {
    const list = [new DOMRect(0, 0, 10, 10)];
    return Object.assign(list, { item: (i: number) => list[i] ?? null }) as unknown as DOMRectList;
  });
}

/** A button (named `label`) that mounts an overlay and unmounts it when the overlay calls onClose. */
export function OpenerHarness({ label, render }: { label: string; render: (onClose: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>{label}</button>
      {open && render(() => setOpen(false))}
    </>
  );
}

/** Presses Android Back and checks that it closed the open overlay and gave focus back to `opener`. */
export function expectBackClosesTo(opener: HTMLElement): void {
  act(() => {
    expect(handleHardwareBack()).toBe(true);
  });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
}
