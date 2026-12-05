// @vitest-environment jsdom
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fakeLink } from '../test/fakeLink';
import { claimGuestRequests } from '../utils/guestRequests';
import * as toastModule from '../utils/toast';
import GuestRequestCenter from '../components/app/GuestRequestCenter';
import { useGuestRequests } from './useGuestRequests';

describe('useGuestRequests', () => {
  it('collects a request whose feature screen is not open', () => {
    const { result } = renderHook(() => useGuestRequests());
    act(() => fakeLink.emit('onAudioSinkGuestPinPending', 'c1', '1234ABCD', '10.0.0.9', 'Tablet'));
    expect(result.current.requests).toEqual([{ feature: 'audioSink', connId: 'c1', pin: '1234ABCD', remoteAddress: '10.0.0.9', deviceName: 'Tablet' }]);
  });

  it('leaves a request to its feature screen while that screen is open', () => {
    const release = claimGuestRequests('remoteMic');
    const { result } = renderHook(() => useGuestRequests());
    act(() => fakeLink.emit('onRemoteMicGuestPinPending', 'c2', 'PIN', '10.0.0.5', 'Phone'));
    expect(result.current.requests).toEqual([]);
    release();
    act(() => fakeLink.emit('onRemoteMicGuestPinPending', 'c3', 'PIN', '10.0.0.5', 'Phone'));
    expect(result.current.requests.map((r) => r.connId)).toEqual(['c3']);
  });

  it('tells input guests apart by mode, so an open presenter screen does not hide a touchpad request', () => {
    const release = claimGuestRequests('input:presenter');
    const { result } = renderHook(() => useGuestRequests());
    act(() => fakeLink.emit('onInputGuestPinPending', 'p1', 'PIN', '10.0.0.2', 'A', 'presenter'));
    act(() => fakeLink.emit('onInputGuestPinPending', 't1', 'PIN', '10.0.0.3', 'B', 'touchpad'));
    expect(result.current.requests.map((r) => r.feature)).toEqual(['input:touchpad']);
    release();
  });

  it('answers through the feature’s own native call and drops the request', async () => {
    const { result } = renderHook(() => useGuestRequests());
    act(() => fakeLink.emit('onPortalGuestPinPending', 'w1', 'PIN', '10.0.0.7', 'Laptop'));
    await act(() => result.current.answer(result.current.requests[0], 'accept'));
    expect(fakeLink.mock('acceptPortalGuest')).toHaveBeenCalledWith('w1');
    expect(result.current.requests).toEqual([]);

    act(() => fakeLink.emit('onInputGuestPinPending', 'r1', 'PIN', '10.0.0.8', 'TV', 'remotecontrol'));
    await act(() => result.current.answer(result.current.requests[0], 'block'));
    expect(fakeLink.mock('blockInputGuest')).toHaveBeenCalledWith('r1');
  });

  it('says so when an answer does not go through', async () => {
    const error = vi.spyOn(toastModule.toast, 'error');
    fakeLink.mock('rejectJoystickGuest').mockRejectedValue(new Error('gone'));
    const { result } = renderHook(() => useGuestRequests());
    act(() => fakeLink.emit('onJoystickGuestPinPending', 'j1', 'PIN', '10.0.0.4', 'Pad'));
    await act(() => result.current.answer(result.current.requests[0], 'reject'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('gone'));
  });
});

describe('GuestRequestCenter', () => {
  it('shows the oldest feature’s requests in that feature’s own words and answers them', async () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    const requests = [
      { feature: 'walkie' as const, connId: 'k1', pin: 'AAAA1111', remoteAddress: '10.0.0.1', deviceName: 'Kid phone' },
      { feature: 'audioSink' as const, connId: 'a1', pin: 'BBBB2222', remoteAddress: '10.0.0.2', deviceName: 'Tablet' },
    ];
    render(<GuestRequestCenter requests={requests} answer={answer} />);
    expect(screen.getByText('Walkie Talkie Request')).toBeInTheDocument();
    expect(screen.queryByText('Audio Relay Request')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getAllByRole('button', { name: /accept|allow/i })[0]);
    expect(answer).toHaveBeenCalledWith(requests[0], 'accept');
  });
});
