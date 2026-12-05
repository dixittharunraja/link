// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeLink } from '../../test/fakeLink';
import { FakeAudioContext, FakeMediaStream, installMediaFakes } from '../../test/media';
import type { PeerDevice } from '../../types/peer';
import { addressCandidates, findPairedPeer, guestHostList, stripLinkScheme } from './address';
import { broadcastSignal, sendSignal, signalKind } from './transport';
import { WalkieMixer } from './WalkieMixer';
import { initialWalkieState, walkieReducer, type WalkieState } from './walkieState';
import { GUEST_LINK_ID } from './walkieTypes';

const W = 'link.walkietalkie.';

describe('walkie address parsing', () => {
  it('reads scanned link: codes and typed lists', () => {
    expect(stripLinkScheme('  link:10.0.0.5,10.1.0.5:7003 ')).toBe('10.0.0.5,10.1.0.5');
    expect(stripLinkScheme('10.0.0.5')).toBe('10.0.0.5');
    expect(guestHostList(' 10.0.0.5 , ,10.1.0.5 ')).toBe('10.0.0.5,10.1.0.5');
    expect(guestHostList(' , ')).toBe('');
    expect(addressCandidates('10.0.0.5:7003,[fe80::1], ,')).toEqual(['10.0.0.5', 'fe80']);
  });

  it('matches only paired devices, on any of their addresses', () => {
    const peers = new Map<string, PeerDevice>([
      ['a', { deviceId: 'a', name: 'Stranger', ipAddress: '10.0.0.9', trusted: false }],
      ['b', { deviceId: 'b', name: 'Tab', trusted: true, ...{ ipAddresses: ['10.0.0.9', '10.2.0.9'] } }],
    ]);
    expect(findPairedPeer(peers, ['10.2.0.9'])?.name).toBe('Tab');
    expect(findPairedPeer(peers, ['10.0.0.9'])?.name).toBe('Tab');
    expect(findPairedPeer(peers, ['10.9.9.9'])).toBeUndefined();
  });
});

describe('walkie transport', () => {
  it('picks the channel from the target id and reports failures without throwing', async () => {
    expect(signalKind(W + 'rtc-ice')).toBe('rtc-ice');
    await expect(sendSignal('p1', 'leave')).resolves.toBe(true);
    expect(fakeLink.mock('sendWalkieTalkieSignal')).toHaveBeenCalledWith('p1', W + 'leave', {});
    await sendSignal('guest:c7', 'leave', { sessionId: 's' });
    expect(fakeLink.mock('sendWalkieTalkieGuestSignal')).toHaveBeenCalledWith('c7', W + 'leave', { sessionId: 's' });
    await sendSignal(GUEST_LINK_ID, 'leave');
    expect(fakeLink.mock('sendWalkieTalkieGuestMessage')).toHaveBeenCalledWith(W + 'leave', {});

    fakeLink.mock('broadcastWalkieTalkieSignal').mockRejectedValueOnce(new Error('down'));
    await expect(broadcastSignal('session-query')).resolves.toBe(false);
  });
});

describe('walkieReducer', () => {
  const reduce = (...actions: Parameters<typeof walkieReducer>[1][]): WalkieState => actions.reduce(walkieReducer, initialWalkieState);
  const member = { deviceId: 'p1', name: 'Pixel' };

  it('tracks a session from start to end', () => {
    const hosting = reduce({ type: 'hosting' }, { type: 'members', members: [member] }, { type: 'muted', muted: true });
    expect(hosting).toMatchObject({ inSession: true, isCoordinator: true, members: [member], muted: true });
    expect(walkieReducer(hosting, { type: 'ended' })).toMatchObject({ inSession: false, members: [], muted: false });

    const joined = reduce({ type: 'pin', pin: '1234' }, { type: 'joining' }, { type: 'joinAccepted', members: [member] });
    expect(joined).toMatchObject({ inSession: true, isCoordinator: false, guestJoinPhase: 'idle', pin: '1234', members: [member] });
    expect(reduce({ type: 'phase', phase: 'connecting' }).guestJoinPhase).toBe('connecting');
    expect(reduce({ type: 'error', message: 'x' }, { type: 'hostError', message: 'y' })).toMatchObject({ error: 'x', hostError: 'y' });
  });

  it('keeps discovered sessions and pending guests unique', () => {
    const found = reduce(
      { type: 'discovered', deviceId: 'p1', session: { sessionId: 's1', name: 'Pixel' } },
      { type: 'discovered', deviceId: 'p1', session: { sessionId: 's2', name: 'Pixel' } },
    );
    expect(found.discovered.get('p1')?.sessionId).toBe('s2');
    expect(walkieReducer(found, { type: 'undiscovered', deviceId: 'nobody' })).toBe(found);
    expect(walkieReducer(found, { type: 'undiscovered', deviceId: 'p1' }).discovered.size).toBe(0);

    const guest = { connId: 'g1', pin: '1', remoteAddress: '10.0.0.1' };
    const pending = reduce({ type: 'guestPending', guest }, { type: 'guestPending', guest: { ...guest, pin: '2' } });
    expect(pending.pendingGuests).toEqual([{ ...guest, pin: '2' }]);
    expect(walkieReducer(pending, { type: 'guestGone', connId: 'g1' }).pendingGuests).toEqual([]);
    expect(walkieReducer(pending, { type: 'guestsCleared' }).pendingGuests).toEqual([]);
  });
});

describe('WalkieMixer', () => {
  beforeEach(() => {
    installMediaFakes();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.querySelectorAll('audio').forEach((el) => el.remove());
  });
  const stream = () => new FakeMediaStream() as unknown as MediaStream;

  it('plays voices at the current volume, even ones that arrive after it changed', () => {
    const mixer = new WalkieMixer();
    mixer.addMember('a');
    mixer.setVolume(0.3);
    mixer.memberVoice('a', stream());
    expect(document.querySelector('audio')!.volume).toBeCloseTo(0.3);
  });

  it('ignores a voice from a member that already left', () => {
    const mixer = new WalkieMixer();
    mixer.memberVoice('ghost', stream());
    mixer.addMember('a');
    mixer.removeMember('a');
    mixer.removeMember('a');
    mixer.memberVoice('a', stream());
    expect(document.querySelectorAll('audio')).toHaveLength(0);
  });

  it('reuses one element for the coordinator mix and removes it on close', () => {
    const mixer = new WalkieMixer();
    mixer.playInbound(stream());
    mixer.playInbound(stream());
    mixer.setVolume(0.6);
    expect(document.querySelectorAll('audio')).toHaveLength(1);
    expect(document.querySelector('audio')!.volume).toBeCloseTo(0.6);
    mixer.close();
    expect(document.querySelectorAll('audio')).toHaveLength(0);
  });

  it('survives nodes that are already disconnected', () => {
    const mixer = new WalkieMixer();
    mixer.addMember('a');
    mixer.memberVoice('a', stream());
    const ctx = FakeAudioContext.instances[0];
    ctx.sources[0].disconnect.mockImplementation(() => {
      throw new Error('gone');
    });
    ctx.destinations[0].disconnect.mockImplementation(() => {
      throw new Error('gone');
    });
    expect(() => mixer.removeMember('a')).not.toThrow();
    expect(document.querySelectorAll('audio')).toHaveLength(0);
  });
});
