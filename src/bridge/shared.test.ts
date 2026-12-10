import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFeatures } from './shared';

describe('loadFeatures', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps only the names the page knows', async () => {
    await expect(loadFeatures(() => Promise.resolve(['vibrate', 'notAFeature']))).resolves.toEqual(['vibrate']);
  });

  it('starts the page without optional screens when the core never answers', async () => {
    vi.useFakeTimers();
    const features = loadFeatures(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(3000);
    await expect(features).resolves.toEqual([]);
  });
});
