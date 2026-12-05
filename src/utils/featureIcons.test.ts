import { describe, expect, it } from 'vitest';
import { FEATURE_ICONS } from './featureIcons';

describe('FEATURE_ICONS', () => {
  it('gives every feature its own icon', () => {
    const icons = Object.values(FEATURE_ICONS);
    expect(icons.length).toBeGreaterThan(10);
    expect(new Set(icons).size).toBe(icons.length);
  });
});
