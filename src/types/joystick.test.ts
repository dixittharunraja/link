// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from 'vitest';
import {
  BUILTIN_MODES_STORAGE_KEY,
  CUSTOM_PRESETS_STORAGE_KEY,
  DEFAULT_ACTIVE_MODES,
  DEFAULT_CUSTOM_LAYOUT,
  HAPTICS_STORAGE_KEY,
  LAYOUT_STORAGE_KEY,
  SKIN_STORAGE_KEY,
  STICK_DEADZONE,
  genPresetId,
  isBuiltinLayout,
  loadCustomPresetsFromStorage,
  loadJoystickBuiltinModesFromStorage,
  loadJoystickHapticsFromStorage,
  loadJoystickLayoutFromStorage,
  loadJoystickSkinFromStorage,
  nextPresetName,
  stickResponse,
  triggerDragFactorForSensitivity,
  wheelDegreesForSensitivity,
  type CustomPreset,
} from './joystick';

describe('stickResponse', () => {
  it('is zero inside the deadzone and full at the edge for every sensitivity', () => {
    for (const s of [0, 25, 50, 75, 100]) {
      expect(stickResponse(0, s)).toBe(0);
      expect(stickResponse(STICK_DEADZONE, s)).toBe(0);
      expect(stickResponse(1, s)).toBeCloseTo(1, 10);
    }
  });

  it('is linear at the neutral setting', () => {
    const mid = stickResponse(0.52, 50);
    expect(mid).toBeCloseTo((0.52 - STICK_DEADZONE) / (1 - STICK_DEADZONE), 10);
  });

  it('gives finer control near the centre below neutral and more output above it', () => {
    const m = 0.5;
    expect(stickResponse(m, 0)).toBeLessThan(stickResponse(m, 50));
    expect(stickResponse(m, 25)).toBeLessThan(stickResponse(m, 50));
    expect(stickResponse(m, 75)).toBeGreaterThan(stickResponse(m, 50));
    expect(stickResponse(m, 100)).toBeGreaterThan(stickResponse(m, 75));
  });

  it('saturates at half travel at the highest sensitivity', () => {
    expect(stickResponse(0.4, 100)).toBeLessThan(1);
    expect(stickResponse(0.53, 100)).toBe(1);
  });

  it('never decreases as the thumb moves out', () => {
    for (const s of [0, 30, 50, 80, 100]) {
      let previous = 0;
      for (let m = 0; m <= 1.0001; m += 0.01) {
        const value = stickResponse(m, s);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
  });

  it('clamps an out-of-range sensitivity and thumb distance', () => {
    expect(stickResponse(2, 500)).toBe(stickResponse(1, 100));
    expect(stickResponse(-1, -20)).toBe(0);
  });
});

describe('sensitivity scales', () => {
  it('turns the wheel less and needs a shorter trigger drag as sensitivity rises', () => {
    expect(wheelDegreesForSensitivity(0)).toBe(220);
    expect(wheelDegreesForSensitivity(100)).toBe(60);
    expect(triggerDragFactorForSensitivity(0)).toBe(1);
    expect(triggerDragFactorForSensitivity(100)).toBeCloseTo(0.35, 10);
  });
});

describe('layouts and preset names', () => {
  const preset = (name: string): CustomPreset => ({
    id: name,
    name,
    dpadMode: 'combined',
    faceMode: 'combined',
    modes: { ...DEFAULT_ACTIVE_MODES },
    positions: DEFAULT_CUSTOM_LAYOUT,
  });

  it('knows the two built-in layouts', () => {
    expect(isBuiltinLayout('classic')).toBe(true);
    expect(isBuiltinLayout('driving')).toBe(true);
    expect(isBuiltinLayout('preset-abc')).toBe(false);
  });

  it('names a copy of a built-in layout "Custom", numbering it when taken', () => {
    expect(nextPresetName(null, [])).toBe('Custom');
    expect(nextPresetName(null, [preset('Custom')])).toBe('Custom 2');
    expect(nextPresetName(null, [preset('Custom'), preset('Custom 2')])).toBe('Custom 3');
  });

  it('names a copy of a preset after it, even one named like a built-in layout', () => {
    expect(nextPresetName('Racing', [preset('Racing')])).toBe('Racing copy');
    expect(nextPresetName('Classic', [preset('Classic')])).toBe('Classic copy');
    expect(nextPresetName('Racing', [preset('Racing copy')])).toBe('Racing copy 2');
  });

  it('gives each new preset its own id', () => {
    const a = genPresetId();
    expect(a).toMatch(/^preset-[a-z0-9]+$/);
    expect(genPresetId()).not.toBe(a);
  });
});

describe('loading saved settings', () => {
  beforeEach(() => localStorage.clear());

  it('uses the defaults when nothing is saved', () => {
    expect(loadCustomPresetsFromStorage()).toEqual([]);
    expect(loadJoystickSkinFromStorage()).toBe('xbox');
    expect(loadJoystickHapticsFromStorage()).toBe(true);
    expect(loadJoystickLayoutFromStorage()).toBe('classic');
    const modes = loadJoystickBuiltinModesFromStorage();
    expect(modes.classic).toEqual(DEFAULT_ACTIVE_MODES);
    expect(modes.driving).toMatchObject({ ltMode: 'pull', rtMode: 'pull' });
  });

  it('reads the saved skin, haptics and layout', () => {
    localStorage.setItem(SKIN_STORAGE_KEY, 'ps');
    localStorage.setItem(HAPTICS_STORAGE_KEY, 'off');
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'preset-1');
    expect(loadJoystickSkinFromStorage()).toBe('ps');
    expect(loadJoystickHapticsFromStorage()).toBe(false);
    expect(loadJoystickLayoutFromStorage()).toBe('preset-1');
  });

  it('falls back to the defaults when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(loadCustomPresetsFromStorage()).toEqual([]);
    expect(loadJoystickSkinFromStorage()).toBe('xbox');
    expect(loadJoystickHapticsFromStorage()).toBe(true);
    expect(loadJoystickLayoutFromStorage()).toBe('classic');
    expect(loadJoystickBuiltinModesFromStorage().classic).toEqual(DEFAULT_ACTIVE_MODES);
  });

  it('ignores saved data that is not a list or not JSON', () => {
    localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, '{"id":"x"}');
    expect(loadCustomPresetsFromStorage()).toEqual([]);
    localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, 'not json');
    expect(loadCustomPresetsFromStorage()).toEqual([]);
    localStorage.setItem(BUILTIN_MODES_STORAGE_KEY, 'not json');
    expect(loadJoystickBuiltinModesFromStorage().classic).toEqual(DEFAULT_ACTIVE_MODES);
  });

  it('repairs a damaged or old-format preset instead of dropping it', () => {
    localStorage.setItem(
      CUSTOM_PRESETS_STORAGE_KEY,
      JSON.stringify([
        null,
        {
          id: 'p1',
          name: 'Mine',
          dpadMode: 'separate',
          faceMode: 'separate',
          // An older build kept the modes nested and one trigger sensitivity as a word.
          modes: { ltMode: 'push', rtMode: 'bogus', triggerSensitivity: 'high', lsMode: 'steer', steeringSensitivity: 250 },
          positions: { ls: { x: 5, y: 6, scale: 1.5 }, rs: 'broken', lt: { x: 1, y: 2, sx: 0.5, sy: 0.7 } },
        },
        { name: '', lsSensitivity: 'low', rsSensitivity: 'medium' },
      ]),
    );
    const [empty, mine, legacy] = loadCustomPresetsFromStorage();

    expect(empty.name).toBe('Custom');
    expect(empty.id).toMatch(/^preset-/);
    expect(empty.positions).toEqual(DEFAULT_CUSTOM_LAYOUT);
    expect(empty.dpadMode).toBe('combined');

    expect(mine).toMatchObject({ id: 'p1', name: 'Mine', dpadMode: 'separate', faceMode: 'separate' });
    expect(mine.modes).toMatchObject({
      ltMode: 'push',
      rtMode: 'tap',
      ltSensitivity: 80,
      rtSensitivity: 80,
      lsMode: 'steer',
      steeringSensitivity: 100,
    });
    expect(mine.positions.ls).toEqual({ x: 5, y: 6, sx: 1.5, sy: 1.5 });
    expect(mine.positions.rs).toEqual(DEFAULT_CUSTOM_LAYOUT.rs);
    expect(mine.positions.lt).toEqual({ x: 1, y: 2, sx: 0.5, sy: 0.7 });
    expect(mine.positions.face).toEqual(DEFAULT_CUSTOM_LAYOUT.face);

    expect(legacy.name).toBe('Custom');
    expect(legacy.modes).toMatchObject({ lsSensitivity: 25, rsSensitivity: 50, ltSensitivity: 50, lsMode: 'stick' });
  });

  it('reads the saved modes of the built-in layouts, keeping the default for one not saved', () => {
    localStorage.setItem(BUILTIN_MODES_STORAGE_KEY, JSON.stringify({ classic: { ltMode: 'pull', lsSensitivity: -5 } }));
    const modes = loadJoystickBuiltinModesFromStorage();
    expect(modes.classic).toMatchObject({ ltMode: 'pull', rtMode: 'tap', lsSensitivity: 0 });
    expect(modes.driving).toMatchObject({ ltMode: 'pull', rtMode: 'pull' });
  });
});
