// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { driveMountReducer, initialDriveMount, selectableLetters, useDriveMount } from './useDriveMount';
import { fakeLink } from '../../test/fakeLink';
import { getToasts } from '../../utils/toast';

describe('driveMountReducer', () => {
  it('takes a config, filling what it leaves out', () => {
    const s = driveMountReducer(initialDriveMount, { type: 'config', config: { letters: ['L'] } });
    expect(s).toMatchObject({ preferred: '', occupied: [], letters: ['L'] });
    const full = driveMountReducer(s, { type: 'config', config: { letters: ['L', 'M'], occupiedLetters: ['M'], preferredDriveLetter: 'L' } });
    expect(full).toMatchObject({ preferred: 'L', occupied: ['M'], letters: ['L', 'M'] });
  });

  it('closes the list when a letter is picked and tracks a pending mount', () => {
    const open = driveMountReducer(initialDriveMount, { type: 'list', open: true });
    expect(open.listOpen).toBe(true);
    expect(driveMountReducer(open, { type: 'pick', letter: 'N' })).toMatchObject({ preferred: 'N', listOpen: false });
    expect(driveMountReducer(open, { type: 'busy', busy: true }).busy).toBe(true);
  });

  it('offers the free letters plus the one in use', () => {
    const s = { ...initialDriveMount, letters: ['L', 'M', 'N'], occupied: ['M', 'N'] };
    expect(selectableLetters(s, '')).toEqual(['L']);
    expect(selectableLetters(s, 'N')).toEqual(['L', 'N']);
  });
});

describe('useDriveMount', () => {
  it('loads the config for the device and ignores an answer for a device no longer shown', async () => {
    let answerOld: (v: { letters: string[] }) => void = () => {};
    fakeLink.mock('getDeviceMountConfig').mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }));
    fakeLink.mock('getDeviceMountConfig').mockResolvedValueOnce({ letters: ['P'] });
    const { result, rerender } = renderHook(({ id }) => useDriveMount(id, false), { initialProps: { id: 'old' } });
    rerender({ id: 'new' });
    await waitFor(() => expect(result.current.state.letters).toEqual(['P']));
    await act(async () => answerOld({ letters: ['Z'] }));
    expect(result.current.state.letters).toEqual(['P']);
  });

  it('keeps the letter in use when changing it fails', async () => {
    fakeLink.mock('getDeviceMountConfig').mockResolvedValue({ letters: ['L', 'M'], preferredDriveLetter: 'L' });
    const { result } = renderHook(() => useDriveMount('d1', false));
    await waitFor(() => expect(result.current.state.preferred).toBe('L'));
    fakeLink.mock('setDeviceMountLetter').mockRejectedValueOnce(new Error('taken'));
    await act(() => result.current.chooseLetter('M'));
    expect(result.current.state.preferred).toBe('L');
    expect(getToasts().map((t) => t.message)).toContain('Could not change the drive letter: taken');
  });

  it('is busy until a mount settles, and reports a failed mount', async () => {
    let finish: (ok: boolean) => void = () => {};
    fakeLink.mock('fsMountDevice').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useDriveMount('d1', false));
    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.toggleMount(); });
    expect(result.current.state.busy).toBe(true);
    await act(async () => { finish(true); await pending; });
    expect(result.current.state.busy).toBe(false);

    fakeLink.mock('fsMountDevice').mockRejectedValueOnce(new Error('no driver'));
    await act(() => result.current.toggleMount());
    expect(getToasts().map((t) => t.message)).toContain('Could not mount the drive: no driver');
    expect(result.current.state.busy).toBe(false);
  });
});
