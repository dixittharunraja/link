// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { fakeLink } from '../test/fakeLink';
import { getToasts } from '../utils/toast';
import { useShareOffers } from './useShareOffers';
import { formatBytes } from '../i18n';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { ShareOffer } from '../types/link';

const platform = vi.hoisted(() => ({ android: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  IS_TV: false,
  GUEST_REMOTE_CONTROL_ID: 'guest-remote-control',
}));

const offer = (id: string, extra: Partial<ShareOffer> = {}): ShareOffer => ({
  transferId: id, deviceId: 'phone', deviceName: 'Pixel', count: 1, totalSize: 2048, names: ['a.jpg'], ...extra,
});

function setup() {
  const addLog = vi.fn();
  const hook = renderHook(() => {
    const [modal, setModal] = useState<ModalDialogProps | null>(null);
    useShareOffers(addLog, modal, setModal);
    return { modal, setModal };
  });
  return { addLog, ...hook };
}

describe('useShareOffers', () => {
  it('asks about one offer at a time, ignoring a duplicate', () => {
    platform.android = false;
    const { result } = setup();
    act(() => {
      fakeLink.emit('onShareOffer', offer('t1'));
      fakeLink.emit('onShareOffer', offer('t1'));
      fakeLink.emit('onShareOffer', offer('t2', { count: 5, names: ['x.txt', 'y.txt'], deviceName: 'Tab' }));
    });
    expect(result.current.modal).toMatchObject({ type: 'confirm', title: 'Pixel wants to send you 1 file', confirmLabel: 'Accept', cancelLabel: 'Reject' });
    expect(result.current.modal?.message).toContain(`a.jpg (${formatBytes(2048)})`);

    act(() => result.current.modal?.onCancel?.());
    expect(fakeLink.mock('rejectShare')).toHaveBeenCalledWith('t1');
    expect(result.current.modal?.title).toBe('Tab wants to send you 5 files');
    expect(result.current.modal?.message).toContain('x.txt, y.txt and 3 more');
  });

  it('accepts into the folder the user picks, and keeps asking if the picker is closed', async () => {
    platform.android = false;
    const { result } = setup();
    act(() => fakeLink.emit('onShareOffer', offer('t1')));

    fakeLink.mock('pickPortalSaveDir').mockResolvedValueOnce(null);
    await act(async () => {
      await result.current.modal?.onConfirm?.();
    });
    expect(fakeLink.mock('acceptShare')).not.toHaveBeenCalled();
    expect(result.current.modal).not.toBeNull();

    fakeLink.mock('pickPortalSaveDir').mockResolvedValueOnce('C:\\Downloads');
    await act(async () => {
      await result.current.modal?.onConfirm?.();
    });
    expect(fakeLink.mock('acceptShare')).toHaveBeenCalledWith('t1', 'C:\\Downloads');
    expect(result.current.modal).toBeNull();
  });

  it('reports a failed accept', async () => {
    platform.android = false;
    fakeLink.mock('pickPortalSaveDir').mockResolvedValue('D:\\');
    fakeLink.mock('acceptShare').mockRejectedValue(new Error('disk full'));
    const { result, addLog } = setup();
    act(() => fakeLink.emit('onShareOffer', offer('t1')));
    await act(async () => {
      await result.current.modal?.onConfirm?.();
    });
    expect(addLog).toHaveBeenCalledWith('Could not accept the files: disk full');
    expect(getToasts().at(-1)?.message).toContain('disk full');
  });

  it('closes the prompt when the sender withdraws the shown offer, and drops queued ones', () => {
    platform.android = false;
    const { result, addLog } = setup();
    act(() => {
      fakeLink.emit('onShareOffer', offer('t1'));
      fakeLink.emit('onShareOffer', offer('t2', { deviceName: 'Second' }));
      fakeLink.emit('onShareOffer', offer('t3', { deviceName: 'Third' }));
    });
    act(() => fakeLink.emit('onShareOfferClosed', 't2'));
    expect(result.current.modal?.title).toContain('Pixel');
    act(() => fakeLink.emit('onShareOfferClosed', 't1'));
    expect(result.current.modal?.title).toContain('Third');

    act(() => {
      fakeLink.emit('onShareStatus', { transferId: 't3', deviceId: 'p', state: 'offered', message: 'quiet' });
      fakeLink.emit('onShareStatus', { transferId: 't3', deviceId: 'p', state: 'done', message: 'Saved 1 file' });
    });
    expect(addLog).toHaveBeenCalledTimes(1);
    expect(addLog).toHaveBeenCalledWith('Saved 1 file');
  });

  it('waits for another dialog to close first', async () => {
    platform.android = false;
    const { result } = setup();
    act(() => result.current.setModal({ type: 'info', title: 'Busy' }));
    act(() => fakeLink.emit('onShareOffer', offer('t1')));
    expect(result.current.modal?.title).toBe('Busy');
    act(() => result.current.setModal(null));
    await waitFor(() => expect(result.current.modal?.title).toContain('Pixel'));
  });

  it('is off on Android', () => {
    platform.android = true;
    setup();
    expect(fakeLink.listenerCount('onShareOffer')).toBe(0);
  });
});
