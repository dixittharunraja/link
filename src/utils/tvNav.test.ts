// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom has no layout, so every element the D-pad can reach is given a box by hand, and the hit test the
// module uses to find what is painted at a point is answered from those boxes (last placed wins, and an
// element with pointer-events:none is never hit, as in a browser).
const boxes = new Map<Element, DOMRect>();

function place<T extends Element>(el: T, left: number, top: number, width = 100, height = 40, hittable = true): T {
  const rect = { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  boxes.delete(el);
  if (hittable) boxes.set(el, rect as DOMRect);
  el.getBoundingClientRect = () => rect as DOMRect;
  return el;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  parent.appendChild(el);
  return el;
}

function button(label: string, parent: Element, left: number, top: number, className = ''): HTMLButtonElement {
  const el = make('button', parent);
  el.textContent = label;
  if (className) el.className = className;
  return place(el, left, top);
}

// A container that does not clip, so the reachability check looks past it to the hit test.
function open<T extends HTMLElement>(el: T): T {
  el.style.overflowX = 'visible';
  el.style.overflowY = 'visible';
  return el;
}

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}

const focused = () => document.activeElement;
// The focus keeper reacts to DOM and focus changes after a short delay.
const tick = (ms = 100) => vi.advanceTimersByTimeAsync(ms);

// Every test gets a fresh copy of the module (its first-key flag, the menu entry it came from, its editing
// state), and the listeners and observer it installed are taken away again afterwards.
let stop: (() => void) | null = null;
let back: () => boolean = () => false;

async function start(): Promise<void> {
  vi.resetModules();
  const observers: MutationObserver[] = [];
  const Real = window.MutationObserver;
  class Recorded extends Real {
    constructor(callback: MutationCallback) {
      super(callback);
      observers.push(this);
    }
  }
  window.MutationObserver = Recorded;
  const listen = vi.spyOn(document, 'addEventListener');
  try {
    const tv = await import('./tvNav');
    const backNav = await import('./backNav');
    tv.initTvNav();
    back = backNav.handleHardwareBack;
  } finally {
    window.MutationObserver = Real;
  }
  const added = listen.mock.calls.slice();
  listen.mockRestore();
  stop = () => {
    added.forEach(([type, fn, options]) => document.removeEventListener(type, fn, options));
    observers.forEach((o) => o.disconnect());
  };
}

// Uses up the module's first-key behaviour (it only restores the highlighted menu entry) so later presses move.
function prime(): void {
  nav1.focus();
  press('ArrowUp');
  nav1.blur();
}

let sidebar: HTMLDivElement;
let main: HTMLDivElement;
let nav1: HTMLButtonElement;
let nav2: HTMLButtonElement;
let a: HTMLButtonElement;
let b: HTMLButtonElement;
let c: HTMLButtonElement;
let d: HTMLButtonElement;

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = (x: number, y: number) => {
    let hit: Element | null = null;
    boxes.forEach((r, el) => {
      if (!el.isConnected || getComputedStyle(el).pointerEvents === 'none') return;
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) hit = el;
    });
    return hit;
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  boxes.clear();
  document.body.innerHTML = '';
  //  sidebar        page
  //  [Home]         [A] [B]
  //  [Files]        [C] [D]
  sidebar = make('div', document.body, { class: 'sidebar' });
  main = make('div', document.body, { class: 'main-container' });
  nav1 = button('Home', sidebar, 0, 0, 'nav-item active');
  nav2 = button('Files', sidebar, 0, 50, 'nav-item');
  a = button('A', main, 200, 0);
  b = button('B', main, 320, 0);
  c = button('C', main, 200, 60);
  d = button('D', main, 320, 60);
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('the first key press', () => {
  beforeEach(start);

  it('starts from the highlighted menu entry', () => {
    a.focus();
    const event = press('ArrowDown');
    expect(focused()).toBe(nav1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('is the first arrow, not the first key', () => {
    a.focus();
    expect(press('Enter').defaultPrevented).toBe(false);
    press('ArrowDown');
    expect(focused()).toBe(nav1);
  });

  it('moves normally when there is no highlighted entry', () => {
    nav1.classList.remove('active');
    a.focus();
    press('ArrowRight');
    expect(focused()).toBe(b);
  });

  it('moves normally when the highlighted entry already has focus', () => {
    nav1.focus();
    press('ArrowRight');
    expect(focused()).toBe(a);
  });

  it('moves normally inside an open dialog', () => {
    const layer = make('div', document.body, { 'data-tv-layer': '' });
    const yes = button('Yes', layer, 400, 300);
    const no = button('No', layer, 520, 300);
    yes.focus();
    press('ArrowRight');
    expect(focused()).toBe(no);
  });
});

describe('D-pad navigation', () => {
  beforeEach(async () => {
    await start();
    prime();
  });

  it('moves spatially through a grid and swallows the key', () => {
    nav1.focus();
    press('ArrowRight');
    expect(focused()).toBe(a);
    press('ArrowRight');
    expect(focused()).toBe(b);
    press('ArrowDown');
    expect(focused()).toBe(d);
    press('ArrowLeft');
    expect(focused()).toBe(c);
    press('ArrowRight');
    expect(focused()).toBe(d);
    const event = press('ArrowUp');
    expect(focused()).toBe(b);
    expect(event.defaultPrevented).toBe(true);
  });

  it('returns Left from the page to the menu entry that led in', () => {
    nav2.focus();
    press('ArrowRight');
    expect(focused()).toBe(c);
    press('ArrowUp');
    expect(focused()).toBe(a);
    press('ArrowLeft');
    expect(focused()).toBe(nav2);
  });

  it('returns Left to the highlighted entry once the one that led in is gone', () => {
    nav2.focus();
    press('ArrowRight');
    expect(focused()).toBe(c);
    nav2.remove();
    press('ArrowLeft');
    expect(focused()).toBe(nav1);
  });

  it('stays put on Left when no menu entry is highlighted', () => {
    nav1.classList.remove('active');
    a.focus();
    const event = press('ArrowLeft');
    expect(focused()).toBe(a);
    expect(event.defaultPrevented).toBe(true);
  });

  it('steps out of a card to the card itself before leaving for the menu', () => {
    main.replaceChildren();
    const card = place(make('div', main, { tabindex: '0' }), 200, 120, 400, 100);
    const perm = button('Permissions', card, 450, 150);
    perm.focus();
    press('ArrowLeft');
    expect(focused()).toBe(card);
    // From the card itself there is nothing further left, so the menu takes over.
    press('ArrowLeft');
    expect(focused()).toBe(nav1);
  });

  it('skips a card that cannot take focus on the way to the menu', () => {
    main.replaceChildren();
    const card = place(make('div', main, { tabindex: '-1' }), 200, 120, 400, 100);
    const perm = button('Permissions', card, 450, 150);
    perm.focus();
    press('ArrowLeft');
    expect(focused()).toBe(nav1);
  });

  it('keeps Up and Down in the page from jumping to the menu', () => {
    a.focus();
    press('ArrowUp');
    expect(focused()).toBe(a);
  });

  it('keeps Up and Down in the menu from jumping into the page', () => {
    button('E', main, 200, 200);
    nav2.focus();
    press('ArrowDown');
    expect(focused()).toBe(nav2);
    press('ArrowUp');
    expect(focused()).toBe(nav1);
  });

  it('enters the page from the menu even when nothing lines up', () => {
    main.replaceChildren();
    const e = button('E', main, 200, 200);
    nav1.focus();
    press('ArrowRight');
    expect(focused()).toBe(e);
  });

  it('does not move sideways when nothing is in that direction', () => {
    b.focus();
    const event = press('ArrowRight');
    expect(focused()).toBe(b);
    expect(event.defaultPrevented).toBe(true);
  });

  it('lands on the menu entry when nothing usable has focus', () => {
    press('ArrowRight');
    expect(focused()).toBe(nav1);
  });

  it('lands on the top-left target when there is no menu', () => {
    sidebar.remove();
    press('ArrowDown');
    expect(focused()).toBe(a);
  });

  it('treats a focused element that is not a target as no focus at all', () => {
    const inert = place(make('div', main, { tabindex: '-1' }), 200, 200);
    inert.focus();
    press('ArrowRight');
    expect(focused()).toBe(nav1);
  });

  it('skips disabled and hidden targets', () => {
    const disabled = button('disabled', main, 440, 0);
    disabled.disabled = true;
    button('aria-disabled', main, 560, 0).setAttribute('aria-disabled', 'true');
    place(button('tiny', main, 680, 0), 680, 0, 1, 1);
    place(button('flat', main, 700, 0), 700, 0, 40, 1);
    button('invisible', main, 760, 0).style.visibility = 'hidden';
    button('undisplayed', main, 780, 0).style.display = 'none';
    button('transparent', main, 800, 0).style.opacity = '0';
    button('hidden', make('div', main, { 'aria-hidden': 'true' }), 820, 0);
    button('inert', make('div', main, { inert: '' }), 840, 0);
    const far = button('far', main, 900, 0);

    b.focus();
    press('ArrowRight');
    expect(focused()).toBe(far);
  });

  it('moves between a card and the controls inside it', () => {
    main.replaceChildren();
    const card = place(make('div', main, { tabindex: '0' }), 200, 100, 300, 80);
    const inner = button('inner', card, 380, 135);
    card.focus();
    press('ArrowDown');
    expect(focused()).toBe(inner);

    place(inner, 380, 100);
    card.focus();
    press('ArrowUp');
    expect(focused()).toBe(inner);

    place(inner, 380, 120);
    card.focus();
    press('ArrowRight');
    expect(focused()).toBe(inner);

    place(inner, 210, 120);
    card.focus();
    press('ArrowLeft');
    expect(focused()).toBe(inner);
  });

  it('enters a card rather than the control inside it from above', () => {
    main.replaceChildren();
    const top = button('top', main, 200, 0);
    const card = place(make('div', main, { tabindex: '0' }), 200, 100, 300, 80);
    button('inner', card, 380, 120);
    top.focus();
    press('ArrowDown');
    expect(focused()).toBe(card);
  });

  it('enters a row below a wide control at its first element', () => {
    main.replaceChildren();
    const wide = place(button('wide', main, 200, 0), 200, 0, 400, 40);
    const r1 = button('r1', main, 200, 100);
    button('r2', main, 320, 100);
    button('r3', main, 440, 100);
    wide.focus();
    press('ArrowDown');
    expect(focused()).toBe(r1);
  });

  it('enters a row from a far-off control at its first element', () => {
    main.replaceChildren();
    const far = button('far', main, 600, 0);
    const r1 = button('r1', main, 200, 100);
    button('r2', main, 320, 100);
    far.focus();
    press('ArrowDown');
    expect(focused()).toBe(r1);
  });

  it('does not count a card beside the target as a member of its row', () => {
    main.replaceChildren();
    const top = place(button('top', main, 200, 0), 200, 0, 520, 40);
    const card = place(make('div', main, { tabindex: '0' }), 200, 100, 200, 40);
    const inner = button('inner', card, 210, 100);
    button('r', main, 410, 100);
    top.focus();
    press('ArrowDown');
    // The row starts at the card's inner button, not at the card around it.
    expect(focused()).toBe(inner);
  });

  it('leaves the card it starts in out of the row it enters', () => {
    main.replaceChildren();
    const card = place(make('div', main, { tabindex: '0' }), 200, 0, 300, 200);
    const inside = button('inside', card, 210, 10);
    const q = button('Q', main, 600, 150);
    inside.focus();
    press('ArrowDown');
    expect(focused()).toBe(q);
  });

  it('scrolls the enclosing list when nothing is further that way', () => {
    main.replaceChildren();
    const list = make('div', main);
    list.style.overflowY = 'auto';
    Object.defineProperty(list, 'scrollHeight', { value: 1000 });
    Object.defineProperty(list, 'clientHeight', { value: 300 });
    const scrollBy = vi.fn();
    list.scrollBy = scrollBy;
    // A scrollable wrapper that has no room left to scroll is passed over.
    const wrapper = make('div', list);
    wrapper.style.overflowY = 'scroll';
    const row = button('row', wrapper, 200, 100);
    row.focus();

    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 160 });
    press('ArrowUp');
    expect(scrollBy).toHaveBeenLastCalledWith({ top: -160 });
    expect(focused()).toBe(row);
  });

  it('does nothing, without throwing, when there is nothing to focus', () => {
    document.body.innerHTML = '<p>empty</p>';
    const event = press('ArrowDown');
    expect(event.defaultPrevented).toBe(true);
    expect(focused()).toBe(document.body);
  });
});

describe('the top bar', () => {
  let bar: HTMLDivElement;
  let dev: HTMLButtonElement;

  beforeEach(async () => {
    await start();
    prime();
    //  [Home]  ... top bar ...            [device]
    //  [Files] [P] [Q]
    bar = make('div', document.body, { class: 'top-bar' });
    dev = button('device', bar, 600, 0);
    place(nav1, 0, 60);
    place(nav2, 0, 110);
    main.replaceChildren();
  });

  it('sends Up from the top of the page to its menu entry', () => {
    const p = button('P', main, 200, 60);
    p.focus();
    press('ArrowUp');
    expect(focused()).toBe(nav1);
  });

  it('sends Up from a control in a top card to that card', () => {
    const card = place(make('div', main, { tabindex: '0' }), 200, 60, 300, 80);
    const perm = button('Permissions', card, 380, 80);
    button('P', main, 200, 160);
    perm.focus();
    press('ArrowUp');
    expect(focused()).toBe(card);
  });

  it('reaches the top bar from the page when there is no menu', () => {
    sidebar.remove();
    const p = button('P', main, 200, 60);
    p.focus();
    press('ArrowUp');
    expect(focused()).toBe(dev);
    // Down from the device card goes into the page when there is no menu to go to.
    press('ArrowDown');
    expect(focused()).toBe(p);
  });

  it('goes from the menu up to the device card and back down to the menu', () => {
    button('P', main, 200, 60);
    nav1.focus();
    press('ArrowUp');
    expect(focused()).toBe(dev);
    press('ArrowDown');
    expect(focused()).toBe(nav1);
  });

  it('enters the page, not the top bar, on Right from the menu', () => {
    place(dev, 150, 60);
    const p = button('P', main, 300, 60);
    nav1.focus();
    press('ArrowRight');
    expect(focused()).toBe(p);
  });

  it('keeps a control scrolled under the top bar out of the row it enters', () => {
    const above = button('above', main, 200, -100);
    const p = button('P', main, 200, 0);
    place(dev, 400, 0);
    above.focus();
    press('ArrowDown');
    expect(focused()).toBe(p);
  });
});

describe('what is reachable', () => {
  beforeEach(async () => {
    await start();
    prime();
    open(main);
    open(sidebar);
  });

  it('passes over targets painted under something else, or not painted at all', () => {
    // B is covered by a later element; E is never the thing hit at its centre.
    place(make('div', main), 320, 0);
    place(button('E', main, 440, 0), 440, 0, 100, 40, false);
    const f = button('F', main, 560, 0);
    // G lets clicks through to its holder; H is hit through its label.
    const holder = place(open(make('div', main)), 680, 0);
    const g = button('G', holder, 680, 0);
    g.style.pointerEvents = 'none';
    const h = button('H', main, 800, 0);
    place(make('span', h), 800, 0);

    a.focus();
    press('ArrowRight');
    expect(focused()).toBe(f);
    press('ArrowRight');
    expect(focused()).toBe(g);
    press('ArrowRight');
    expect(focused()).toBe(h);
  });

  it('reaches an item scrolled out of its list even though something else is painted there', () => {
    const list = place(make('div', main), 200, 100, 300, 60);
    list.style.overflowY = 'visible';
    list.style.overflowX = 'auto';
    const item = button('item', list, 600, 110);
    place(make('div', document.body), 600, 110);
    a.focus();
    press('ArrowDown');
    expect(focused()).toBe(c);
    press('ArrowDown');
    expect(focused()).toBe(item);
  });

  it('treats a large fixed overlay as a dialog', () => {
    const overlay = place(make('div', document.body), 0, 0, 1024, 768);
    overlay.style.position = 'fixed';
    const box = place(make('div', overlay), 300, 300, 400, 200);
    const y1 = button('y1', box, 400, 364);
    const y2 = button('y2', box, 520, 364);
    y1.focus();
    press('ArrowRight');
    expect(focused()).toBe(y2);
    press('ArrowRight');
    expect(focused()).toBe(y2);
  });

  it('does not treat a small fixed toast as a dialog', () => {
    const toast = place(make('div', document.body), 462, 364);
    toast.style.position = 'fixed';
    a.focus();
    press('ArrowRight');
    expect(focused()).toBe(b);
  });
});

describe('keys', () => {
  beforeEach(async () => {
    await start();
    prime();
  });

  it('ignores keys with a modifier', () => {
    a.focus();
    for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
      const event = press('ArrowRight', init);
      expect(focused()).toBe(a);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it('ignores keys that are not arrows or OK', () => {
    a.focus();
    expect(press('Escape').defaultPrevented).toBe(false);
    expect(focused()).toBe(a);
  });

  it('ignores OK when nothing has focus', () => {
    expect(press('Enter').defaultPrevented).toBe(false);
  });

  it('clicks a focused non-native control on OK', async () => {
    const card = make('div', main);
    card.style.cursor = 'pointer';
    const onClick = vi.fn();
    card.addEventListener('click', onClick);
    place(card, 200, 120);
    await tick();
    // The focus keeper made the clickable div reachable.
    expect(card.getAttribute('tabindex')).toBe('0');

    card.focus();
    const event = press('Enter');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves native buttons, links, selects and submit inputs to activate themselves', () => {
    const link = make('a', main, { href: '#x' });
    const select = make('select', main);
    const inputs = ['submit', 'button', 'reset'].map((type) => make('input', main, { type }));
    for (const el of [a, link, select, ...inputs]) {
      const onClick = vi.fn();
      el.addEventListener('click', onClick);
      el.focus();
      expect(press('Enter').defaultPrevented).toBe(false);
      expect(onClick).not.toHaveBeenCalled();
    }
  });

  it('toggles a checkbox on OK', () => {
    const box = place(make('input', main, { type: 'checkbox' }), 440, 0);
    box.focus();
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(box.checked).toBe(true);
  });

  it('opens the keyboard for a text box only on OK', () => {
    const input = place(make('input', main, { inputmode: 'numeric' }), 440, 0);
    input.focus();
    expect(input.inputMode).toBe('none');
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(input.inputMode).toBe('numeric');
    expect(focused()).toBe(input);
    // Already editing: OK belongs to the keyboard.
    expect(press('Enter').defaultPrevented).toBe(false);
    input.blur();
    expect(input.inputMode).toBe('numeric');
    expect(input.dataset.tvIm).toBeUndefined();
    // Focus passing over it again keeps the keyboard closed.
    input.focus();
    expect(input.inputMode).toBe('none');
  });

  it('opens the keyboard for a text area on OK', () => {
    const area = place(make('textarea', main), 440, 0);
    area.focus();
    expect(area.inputMode).toBe('none');
    press('Enter');
    expect(area.inputMode).toBe('');
  });

  it('keeps the keyboard open for a text box that is put back while editing', () => {
    const input = place(make('input', main), 440, 0);
    input.focus();
    press('Enter');
    input.remove();
    main.appendChild(input);
    input.focus();
    expect(input.inputMode).toBe('');
  });

  it('leaves Left and Right to the caret inside a text box until it reaches an edge', () => {
    const input = place(make('input', main), 440, 0);
    input.value = 'hello';
    input.focus();
    input.setSelectionRange(2, 2);
    const inside = press('ArrowRight');
    expect(focused()).toBe(input);
    expect(inside.defaultPrevented).toBe(false);
    expect(press('ArrowLeft').defaultPrevented).toBe(false);

    input.setSelectionRange(0, 0);
    press('ArrowLeft');
    expect(focused()).toBe(b);

    const after = button('after', main, 560, 0);
    input.focus();
    input.setSelectionRange(5, 5);
    press('ArrowRight');
    expect(focused()).toBe(after);
  });

  it('moves straight out of a field without a caret', () => {
    const number = place(make('input', main, { type: 'number' }), 440, 0);
    number.focus();
    press('ArrowLeft');
    expect(focused()).toBe(b);

    // Some WebViews throw instead of answering for fields without a selection.
    const odd = place(make('input', main, { type: 'text' }), 560, 0);
    Object.defineProperty(odd, 'selectionStart', {
      get() {
        throw new DOMException('no selection', 'InvalidStateError');
      },
    });
    odd.focus();
    press('ArrowLeft');
    expect(focused()).toBe(number);
  });

  it('leaves Up and Down to the caret inside a text area until it reaches an edge', () => {
    const area = place(make('textarea', main), 200, 120);
    area.value = 'one\ntwo';
    const below = button('below', main, 200, 200);
    area.focus();
    area.setSelectionRange(2, 2);
    expect(press('ArrowUp').defaultPrevented).toBe(false);
    expect(press('ArrowDown').defaultPrevented).toBe(false);
    expect(focused()).toBe(area);

    area.setSelectionRange(0, 0);
    press('ArrowUp');
    expect(focused()).toBe(c);

    area.focus();
    area.setSelectionRange(7, 7);
    press('ArrowDown');
    expect(focused()).toBe(below);
  });

  it('leaves Left and Right to a slider', () => {
    const slider = place(make('input', main, { type: 'range' }), 440, 0);
    slider.focus();
    expect(press('ArrowLeft').defaultPrevented).toBe(false);
    expect(press('ArrowRight').defaultPrevented).toBe(false);
    expect(focused()).toBe(slider);
    // Nothing below lines up with the slider, so the row below is entered at its start.
    press('ArrowDown');
    expect(focused()).toBe(c);
  });
});

describe('a text box focused before start-up', () => {
  it('keeps its own keyboard setting when focus leaves', async () => {
    const input = place(make('input', main, { inputmode: 'numeric' }), 440, 0);
    input.focus();
    await start();
    input.blur();
    expect(input.inputMode).toBe('numeric');
  });

  it('opens the default keyboard on OK', async () => {
    const input = place(make('input', main, { inputmode: 'numeric' }), 440, 0);
    input.focus();
    await start();
    press('Enter');
    expect(input.inputMode).toBe('');
  });
});

describe('the focus keeper', () => {
  beforeEach(async () => {
    await start();
    prime();
    // Focus left the menu for nothing, so the keeper puts it back.
    await tick();
    expect(focused()).toBe(nav1);
  });

  it('makes clickable elements focusable', async () => {
    const plain = make('div', main);
    const clickable = make('div', main);
    const skipped = make('div', main, { 'data-tv-skip': '' });
    const label = make('span', a);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const bare = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    main.append(svg, bare);
    bare.appendChild(circle);
    for (const el of [clickable, skipped, label, svg, circle]) el.style.cursor = 'pointer';
    await tick();
    expect(clickable.getAttribute('tabindex')).toBe('0');
    expect(svg.getAttribute('tabindex')).toBe('0');
    for (const el of [plain, skipped, label, bare, circle]) expect(el.hasAttribute('tabindex')).toBe(false);
  });

  it('traps focus inside the open dialog and gives it back on close', async () => {
    b.focus();
    const layer = make('div', document.body, { 'data-tv-layer': '' });
    const yes = button('Yes', layer, 400, 300);
    const no = button('No', layer, 520, 300);
    no.setAttribute('data-tv-initial', '');
    await tick();
    expect(focused()).toBe(no);

    press('ArrowLeft');
    expect(focused()).toBe(yes);
    // Nothing further left inside the dialog: the page behind it is not reachable.
    press('ArrowLeft');
    expect(focused()).toBe(yes);
    press('ArrowUp');
    expect(focused()).toBe(yes);
    // A change inside the dialog leaves focus where it is.
    make('p', layer);
    await tick();
    expect(focused()).toBe(yes);

    layer.remove();
    await tick();
    expect(focused()).toBe(b);
  });

  it('focuses the selected option of a dropdown, else its first one', async () => {
    const menu = make('div', document.body, { 'data-tv-layer': '' });
    button('one', menu, 400, 300);
    const two = button('two', menu, 400, 350);
    two.setAttribute('aria-selected', 'true');
    await tick();
    expect(focused()).toBe(two);
    menu.remove();

    const plain = make('div', document.body, { 'data-tv-layer': '' });
    const first = button('first', plain, 400, 300);
    button('second', plain, 400, 350);
    await tick();
    expect(focused()).toBe(first);
  });

  it('leaves focus alone for a dialog with nothing to focus', async () => {
    a.focus();
    make('div', document.body, { 'data-tv-layer': '' });
    await tick();
    expect(focused()).toBe(a);
  });

  it('falls back to the menu when the element to return to went away', async () => {
    b.focus();
    const layer = make('div', document.body, { 'data-tv-layer': '' });
    button('OK', layer, 400, 300);
    await tick();
    b.remove();
    layer.remove();
    await tick();
    expect(focused()).toBe(nav1);
  });

  it('remembers nothing when a dialog opens with nothing focused', async () => {
    nav1.blur();
    const layer = make('div', document.body, { 'data-tv-layer': '' });
    button('OK', layer, 400, 300);
    await tick();
    layer.remove();
    await tick();
    // Focus was in the dialog (neither menu nor page) when it closed, so the menu takes it.
    expect(focused()).toBe(nav1);
  });

  it('moves to the first control of a page that re-rendered under focus', async () => {
    a.focus();
    a.remove();
    await tick();
    expect(focused()).toBe(b);
  });

  it('moves on when the focused control is hidden', async () => {
    a.focus();
    a.style.display = 'none';
    make('p', main);
    await tick();
    expect(focused()).toBe(b);
  });

  it('moves to the first row of a list that replaced the one focus was in', async () => {
    main.replaceChildren();
    const row = place(make('div', main, { 'data-tv-item': '', tabindex: '0' }), 200, 0);
    button('device', main, 600, 0);
    row.focus();
    main.replaceChildren();
    const loading = make('p', main);
    await tick(1000);
    expect(focused()).toBe(document.body);

    loading.remove();
    const right = place(make('div', main, { class: 'fx-cell', tabindex: '0' }), 320, 100);
    const left = place(make('div', main, { class: 'fx-cell', tabindex: '0' }), 200, 100);
    await tick(400);
    expect(focused()).toBe(left);
    expect(right).not.toBe(focused());
  });

  it('settles on the page once an opened folder stays empty', async () => {
    main.replaceChildren();
    const row = place(make('div', main, { class: 'fx-row', tabindex: '0' }), 200, 100);
    row.focus();
    main.replaceChildren();
    const retry = button('Retry', main, 200, 100);
    await tick(5000);
    expect(focused()).toBe(document.body);
    await tick(5000);
    expect(focused()).toBe(retry);
  });

  it('gives up on an empty page and returns to the menu', async () => {
    a.focus();
    main.replaceChildren();
    await tick(1000);
    expect(focused()).toBe(document.body);
    await tick(3000);
    expect(focused()).toBe(nav1);
  });

  it('waits longer for a list before returning to the menu', async () => {
    main.replaceChildren();
    const row = place(make('div', main, { 'data-tv-item': '', tabindex: '0' }), 200, 0);
    row.focus();
    main.remove();
    await tick(4000);
    expect(focused()).toBe(document.body);
    await tick(6000);
    expect(focused()).toBe(nav1);
  });

  it('leaves focus nowhere when the menu entry is hidden too', async () => {
    a.focus();
    nav1.style.display = 'none';
    main.remove();
    await tick(4000);
    expect(focused()).toBe(document.body);
  });

  it('hands focus from a hidden switch input back to its visible switch', async () => {
    const label = place(make('label', main, { tabindex: '0' }), 440, 0);
    const box = place(make('input', label, { type: 'checkbox' }), 440, 0, 0, 0);
    box.focus();
    expect(focused()).toBe(label);

    // Without a visible holder the input keeps focus.
    const hiddenLabel = make('label', main, { tabindex: '0' });
    const lone = place(make('input', hiddenLabel, { type: 'checkbox' }), 440, 0, 0, 0);
    lone.focus();
    expect(focused()).toBe(lone);
    const orphan = place(make('input', main, { type: 'checkbox' }), 440, 0, 0, 0);
    orphan.focus();
    expect(focused()).toBe(orphan);
  });

  it('counts focus on an svg control by where it sits', async () => {
    const svg = place(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), 440, 0);
    svg.setAttribute('tabindex', '0');
    main.appendChild(svg);
    svg.focus();
    svg.remove();
    await tick();
    expect(focused()).toBe(a);
  });

  it('forgets the page when focus moves to something outside any element', async () => {
    a.focus();
    document.dispatchEvent(new FocusEvent('focusin'));
    a.remove();
    await tick();
    expect(focused()).toBe(nav1);
  });
});

describe('Back key', () => {
  beforeEach(start);

  it('returns from the page to the menu before leaving', () => {
    d.focus();
    expect(back()).toBe(true);
    expect(focused()).toBe(nav1);
    // From the menu itself Back is not claimed.
    expect(back()).toBe(false);
  });

  it('is not claimed when no menu entry is highlighted', () => {
    nav1.classList.remove('active');
    d.focus();
    expect(back()).toBe(false);
    expect(focused()).toBe(d);
  });
});
