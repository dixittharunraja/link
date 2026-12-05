// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ImageViewer from './ImageViewer';

function renderViewer(props: Partial<React.ComponentProps<typeof ImageViewer>> = {}) {
  const handlers = { onClose: vi.fn(), onPrev: vi.fn(), onNext: vi.fn() };
  render(<ImageViewer url="blob:a" name="a.jpg" hasMultiple {...handlers} {...props} />);
  return handlers;
}

let documentKeys: ((e: KeyboardEvent) => void) | null = null;
afterEach(() => {
  if (documentKeys) document.removeEventListener('keydown', documentKeys, true);
  documentKeys = null;
});

describe('ImageViewer', () => {
  it("turns pictures with the arrow keys before the TV's focus navigation can move focus", () => {
    // tvNav listens on document in the capture phase; the viewer must get left/right first and keep them.
    const tvNav = vi.fn();
    documentKeys = tvNav;
    document.addEventListener('keydown', tvNav, true);
    const { onNext, onPrev } = renderViewer();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(tvNav).not.toHaveBeenCalled();
    // Up and down still move focus between the viewer's buttons.
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(tvNav).toHaveBeenCalledTimes(1);
  });

  it('zooms in on a double tap and back out on the next, without stepping or closing', () => {
    const { onClose, onNext } = renderViewer();
    const img = screen.getByRole('img', { name: 'a.jpg' });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(img, { clientX: 100, clientY: 100, timeStamp: 1000 });
    fireEvent.click(img, { clientX: 100, clientY: 100, timeStamp: 1100 });
    expect(img).toHaveStyle({ width: '1000px' });
    // Zoomed in, the arrows no longer turn the picture and the side buttons are gone.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(onNext).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /next/i })).not.toBeInTheDocument();
    fireEvent.click(img, { timeStamp: 3000 });
    fireEvent.click(img, { timeStamp: 3100 });
    expect(img.style.width).toBe('');
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts below the desktop title bar, which is drawn above it, so its name and buttons are not hidden", () => {
    const bar = document.createElement('div');
    bar.className = 'desktop-titlebar';
    bar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 38, right: 800, bottom: 38, x: 0, y: 0, toJSON: () => ({}) });
    document.body.appendChild(bar);
    try {
      renderViewer();
      expect(screen.getByRole('dialog', { name: 'a.jpg' })).toHaveStyle({ top: '38px' });
    } finally {
      bar.remove();
    }
  });

  it('covers the whole screen where there is no title bar (phone, TV)', () => {
    renderViewer();
    expect(screen.getByRole('dialog', { name: 'a.jpg' }).style.top).toBe('');
  });

  it('says when a picture cannot be shown', () => {
    renderViewer({ url: null, failed: true });
    expect(screen.getByRole('alert')).toHaveTextContent('Link cannot show this picture.');
  });
});
