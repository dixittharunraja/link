import { describe, expect, it } from 'vitest';
import { appendLog } from './logStore';

describe('appendLog', () => {
  it('accepts many more lines than it keeps without throwing', () => {
    for (let i = 0; i < 400; i++) appendLog(`line ${i}`);
    expect(() => appendLog('last')).not.toThrow();
  });
});
