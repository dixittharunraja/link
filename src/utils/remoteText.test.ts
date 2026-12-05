// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { initRemoteText } from './remoteText';

type Handler = (text: string, key: string) => boolean;
let handle: Handler;

beforeAll(() => {
  initRemoteText();
  const fn = (window as unknown as { __linkRemoteText?: Handler }).__linkRemoteText;
  if (!fn) throw new Error('not installed');
  handle = fn;
});

function focusInput(value: string, type = 'text'): HTMLInputElement {
  document.body.innerHTML = '';
  const input = document.createElement('input');
  input.type = type;
  input.value = value;
  document.body.appendChild(input);
  input.focus();
  return input;
}

describe('remote text into the app own text boxes', () => {
  it('declines when no text box has focus', () => {
    document.body.innerHTML = '<button>x</button>';
    (document.querySelector('button') as HTMLButtonElement).focus();
    expect(handle('a', '')).toBe(false);
    focusInput('', 'checkbox');
    expect(handle('a', '')).toBe(false);
  });

  it('inserts text at the caret and fires input', () => {
    const input = focusInput('helo');
    input.setSelectionRange(3, 3);
    const onInput = vi.fn();
    input.addEventListener('input', onInput);
    expect(handle('l', '')).toBe(true);
    expect(input.value).toBe('hello');
    expect(input.selectionStart).toBe(4);
    expect(onInput).toHaveBeenCalled();
  });

  it('replaces a selection', () => {
    const input = focusInput('hello world');
    input.setSelectionRange(6, 11);
    handle('there', '');
    expect(input.value).toBe('hello there');
  });

  it('deletes the character before the caret, or the selection', () => {
    const input = focusInput('abc');
    input.setSelectionRange(3, 3);
    expect(handle('', 'BACKSPACE')).toBe(true);
    expect(input.value).toBe('ab');
    input.setSelectionRange(0, 2);
    handle('', 'DELETE');
    expect(input.value).toBe('');
    // At the start there is nothing to delete, but the key is still consumed.
    expect(handle('', 'DELETE')).toBe(true);
  });

  it('sends Enter as key events to the box', () => {
    const input = focusInput('x');
    const keys: string[] = [];
    input.addEventListener('keydown', (e) => keys.push(`down:${e.key}`));
    input.addEventListener('keyup', (e) => keys.push(`up:${e.key}`));
    expect(handle('', 'ENTER')).toBe(true);
    expect(keys).toEqual(['down:Enter', 'up:Enter']);
  });

  it('works in a textarea and declines an empty insert', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const area = document.querySelector('textarea') as HTMLTextAreaElement;
    area.focus();
    expect(handle('hi', '')).toBe(true);
    expect(area.value).toBe('hi');
    expect(handle('', 'TAB')).toBe(false);
  });

  it('copes with number inputs, which have no selection', () => {
    const input = focusInput('1', 'number');
    expect(handle('2', '')).toBe(true);
    expect(input.value).toBe('12');
  });
});
