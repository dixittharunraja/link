// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { useDialogFocus } from './useDialogFocus';
import { useEscapeAndBack } from './useEscapeAndBack';
import { handleHardwareBack } from '../utils/backNav';

// jsdom lays nothing out, so every element reports no client rects and would count as hidden. Treat
// elements as visible unless they carry `data-hidden`.
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const list = this.hasAttribute('data-hidden') ? [] : [new DOMRect(0, 0, 10, 10)];
    return Object.assign(list, { item: (i: number) => list[i] ?? null }) as unknown as DOMRectList;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function Dialog({ name, onClose, children }: { name: string; onClose: () => void; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref);
  useEscapeAndBack(onClose);
  return (
    <div role="dialog" aria-label={name} ref={ref} tabIndex={-1}>
      <button>{name} first</button>
      <button disabled>{name} disabled</button>
      <button data-hidden>{name} hidden</button>
      <div aria-hidden="true"><button>{name} aria-hidden</button></div>
      {children}
      <button>{name} last</button>
    </div>
  );
}

function Harness() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  const [closed, setClosed] = useState<string[]>([]);
  return (
    <div>
      <button onClick={() => setOuter(true)}>Open</button>
      <span data-testid="closed">{closed.join(',')}</span>
      {outer && (
        <Dialog name="Outer" onClose={() => { setClosed((c) => [...c, 'outer']); setOuter(false); }}>
          <button onClick={() => setInner(true)}>Open inner</button>
          {inner && <Dialog name="Inner" onClose={() => { setClosed((c) => [...c, 'inner']); setInner(false); }} />}
        </Dialog>
      )}
    </div>
  );
}

describe('useDialogFocus with useEscapeAndBack', () => {
  it('moves focus in, traps Tab both ways, and returns focus to the opener', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);

    expect(screen.getByRole('button', { name: 'Outer first' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Outer last' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Outer first' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('lets only the top-most dialog trap Tab and handle Escape', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const openInner = screen.getByRole('button', { name: 'Open inner' });
    await user.click(openInner);

    const innerFirst = screen.getByRole('button', { name: 'Inner first' });
    expect(innerFirst).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Inner last' })).toHaveFocus();
    await user.tab();
    expect(innerFirst).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.getByTestId('closed')).toHaveTextContent(/^inner$/);
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();
    expect(openInner).toHaveFocus();

    // Hardware back closes the remaining dialog.
    let claimed = false;
    act(() => {
      claimed = handleHardwareBack();
    });
    expect(claimed).toBe(true);
    expect(screen.getByTestId('closed')).toHaveTextContent('inner,outer');
  });

  it('keeps focus on an element that already took it, and swallows Tab with nothing focusable', async () => {
    const user = userEvent.setup();
    function Empty() {
      const ref = useRef<HTMLDivElement>(null);
      useDialogFocus(ref);
      return <div role="dialog" aria-label="Empty" ref={ref} tabIndex={-1}><p>Nothing here</p></div>;
    }
    function Auto() {
      const ref = useRef<HTMLDivElement>(null);
      useDialogFocus(ref);
      return (
        <div role="dialog" aria-label="Auto" ref={ref}>
          <button>Plain</button>
          <input aria-label="Name" data-autofocus />
        </div>
      );
    }
    const { unmount } = render(<Empty />);
    expect(screen.getByRole('dialog')).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('dialog')).toHaveFocus();
    unmount();

    render(<Auto />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it('does nothing while closed', () => {
    function Closed() {
      const ref = useRef<HTMLDivElement>(null);
      useDialogFocus(ref, false);
      useEscapeAndBack(() => {}, false);
      return <div ref={ref}><button>Inside</button></div>;
    }
    render(<Closed />);
    expect(screen.getByRole('button', { name: 'Inside' })).not.toHaveFocus();
    expect(handleHardwareBack()).toBe(false);
  });
});
