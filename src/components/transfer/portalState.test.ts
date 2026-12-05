import { describe, expect, it } from 'vitest';
import {
  filesFromUris, initialPortalState, isCleanClose, mergePickedFiles, portalReducer, portalView,
  type PortalAction, type PortalState,
} from './portalState';
import { portalAddresses, portalUrl } from './portalAddresses';

const run = (actions: PortalAction[], from: PortalState = initialPortalState) => actions.reduce(portalReducer, from);

describe('portalReducer: receiving', () => {
  it('starts, fails, stops after idling and restarts with the errors cleared', () => {
    let s = run([{ type: 'receiveFailed', error: 'busy' }]);
    expect(s.receiveError).toBe('busy');
    s = run([{ type: 'receiveStarting' }, { type: 'receiveStarted', port: 8080 }], s);
    expect(s).toMatchObject({ receiving: true, receiveError: null, port: 8080 });
    s = run([{ type: 'receiveStarted' }], s);
    expect(s.port).toBe(8080);
    s = run([{ type: 'stoppedIdle' }], s);
    expect(s).toMatchObject({ receiving: false, stoppedIdle: true });
    s = run([{ type: 'receiveStarting' }], s);
    expect(s.stoppedIdle).toBe(false);
    expect(run([{ type: 'receiveStarted' }, { type: 'receiveEnded' }]).receiving).toBe(false);
  });

  it('only the admitted connection clears the peer’s files when it closes', () => {
    let s = run([
      { type: 'guestPending', guest: { connId: 'c1', pin: '1', remoteAddress: 'a' } },
      { type: 'connectionAdmitted', connId: 'c1', deviceName: 'Pixel' },
      { type: 'peerFilesChanged', files: [{ id: 'f', name: 'f', size: 1 }] },
    ]);
    expect(s.pendingGuests).toEqual([]);
    s = run([{ type: 'connectionClosed', connId: 'loser' }], s);
    expect(s.peerFiles).toHaveLength(1);
    expect(s.connectedDevice?.deviceName).toBe('Pixel');
    s = run([{ type: 'connectionClosed', connId: 'c1' }], s);
    expect(s).toMatchObject({ peerFiles: [], connectedDevice: null, activeConnId: null });
  });

  it('tracks an incoming file for its own connection only and records it once', () => {
    let s = run([
      { type: 'guestPending', guest: { connId: 'c1', pin: '1', remoteAddress: 'a' } },
      { type: 'downloadRequested', fileId: 'f1' },
      { type: 'transferStarted', connId: 'c1', name: 'a.bin', size: 10, at: 5 },
      { type: 'transferProgress', connId: 'other', received: 9 },
      { type: 'transferProgress', connId: 'c1', received: 4 },
    ]);
    expect(s.pendingGuests).toEqual([]);
    expect(s.incoming).toEqual({ connId: 'c1', name: 'a.bin', size: 10, received: 4, startedAt: 5 });
    s = run([{ type: 'transferComplete', connId: 'other', destPath: '/x' }], s);
    expect(s.incoming).not.toBeNull();
    s = run([{ type: 'transferComplete', connId: 'c1', destPath: '/a.bin' }, { type: 'transferComplete', connId: 'c1', destPath: '/a.bin' }], s);
    expect(s).toMatchObject({ incoming: null, downloadingFileId: null, receivedPaths: ['/x', '/a.bin'] });
    expect(run([{ type: 'transferProgress', connId: 'c1', received: 1 }]).incoming).toBeNull();
  });

  it('a failed download request frees its button', () => {
    expect(run([{ type: 'downloadRequested', fileId: 'f' }, { type: 'downloadFailed' }]).downloadingFileId).toBeNull();
  });
});

describe('portalReducer: restoring a running portal', () => {
  it('takes back its mode, port and staged files, unless files were already staged', () => {
    const status = { receiving: true, webMode: true, port: 8123, stagedFiles: [{ name: 'deck.pdf', localPath: 'C:\\deck.pdf' }] };
    const s = run([{ type: 'statusRestored', status }]);
    expect(s).toMatchObject({ receiving: true, webMode: true, port: 8123, pickedFiles: [{ localPath: 'C:\\deck.pdf', relPath: 'deck.pdf' }] });
    const staged = run([{ type: 'filesAdded', files: [{ localPath: '/x', relPath: 'x' }] }, { type: 'statusRestored', status }]);
    expect(staged.pickedFiles).toEqual([{ localPath: '/x', relPath: 'x' }]);
    expect(run([{ type: 'statusRestored', status: {} }])).toEqual(initialPortalState);
  });

  it('restores a hosted connection or a send session', () => {
    expect(run([{ type: 'statusRestored', status: { connected: true, isHost: true, connId: 'c7' } }]).connectedDevice)
      .toEqual({ connId: 'c7', deviceName: 'Peer' });
    expect(run([{ type: 'statusRestored', status: { connected: true, isHost: false, peerName: 'Laptop' } }]))
      .toMatchObject({ senderPhase: 'connected', senderPeerName: 'Laptop' });
    expect(run([{ type: 'statusRestored', status: { connected: true, isHost: true, sending: true } }]))
      .toMatchObject({ senderPhase: 'connected', senderPeerName: null });
    expect(run([{ type: 'statusRestored', status: { connected: true, isHost: true } }]).senderPhase).toBe('idle');
  });
});

describe('portalReducer: sending', () => {
  it('connects, shows the PIN, sends with progress and ends', () => {
    let s = run([{ type: 'connecting' }, { type: 'pinComputed', pin: '5150' }]);
    expect(s).toMatchObject({ senderPhase: 'waiting-pin', pin: '5150' });
    s = run([{ type: 'admitted' }, { type: 'fileStarted', index: 0, count: 1, name: 'big.iso', at: 9 }], s);
    expect(s).toMatchObject({ senderPhase: 'sending', senderPeerName: null, currentFile: { name: 'big.iso', startedAt: 9 } });
    s = run([{ type: 'sendProgress', sent: 1, total: 2 }], s);
    expect(s.sendProgress).toEqual({ sent: 1, total: 2 });
    s = run([{ type: 'sendComplete' }], s);
    expect(s).toMatchObject({ senderPhase: 'connected', sendProgress: null, currentFile: null });
    s = run([{ type: 'peerFilesChanged', files: [{ id: 'f', name: 'f', size: 1 }] }, { type: 'portalEnded' }], s);
    expect(s).toMatchObject({ senderPhase: 'idle', peerFiles: [] });
  });

  it('cancels and leaves', () => {
    const s = run([{ type: 'connecting' }, { type: 'pinComputed', pin: '1' }, { type: 'sendCancelled' }]);
    expect(s).toMatchObject({ senderPhase: 'idle', pin: null });
    expect(run([{ type: 'admitted', peerName: 'PC' }, { type: 'senderLeft' }])).toMatchObject({ senderPhase: 'idle', senderPeerName: null });
    expect(run([{ type: 'connectionAdmitted', connId: 'c', deviceName: 'd' }, { type: 'hostDisconnected' }]).connectedDevice).toBeNull();
  });

  it('a portal error belongs to the send while sending, otherwise to the receiver', () => {
    expect(run([{ type: 'connecting' }, { type: 'portalError', message: 'refused' }])).toMatchObject({ senderPhase: 'error', sendError: 'refused' });
    expect(run([{ type: 'portalError', message: 'disk full' }])).toMatchObject({ senderPhase: 'idle', receiveError: 'disk full', sendError: null });
    expect(run([{ type: 'sendFailed', error: 'no route' }])).toMatchObject({ senderPhase: 'error', sendError: 'no route' });
  });

  it('a clean close ends quietly; a rejection or failure is an error', () => {
    expect(run([{ type: 'connecting' }, { type: 'portalClosed', reason: '1000' }])).toMatchObject({ senderPhase: 'idle', sendError: null });
    expect(run([{ type: 'portalClosed', reason: 'blocked' }])).toMatchObject({ senderPhase: 'error', sendError: 'The other device declined the connection.' });
    expect(run([{ type: 'portalClosed', reason: 'rejected by host' }]).sendError).toBe('The other device declined the connection.');
    expect(run([{ type: 'portalClosed', reason: 'reset' }]).sendError).toBe('reset');
  });
});

describe('portal helpers', () => {
  it('isCleanClose knows the normal close codes and words', () => {
    for (const reason of ['', 'closed', '1000', 'code 1001', 'normal closure', 'clean']) expect(isCleanClose(reason)).toBe(true);
    expect(isCleanClose('timeout')).toBe(false);
  });

  it('merges staged files without duplicates, and names content URIs after their last segment', () => {
    expect(mergePickedFiles([{ localPath: 'a', relPath: 'a' }], [{ localPath: 'a', relPath: 'a' }, { localPath: 'b', relPath: 'b' }]))
      .toEqual([{ localPath: 'a', relPath: 'a' }, { localPath: 'b', relPath: 'b' }]);
    expect(filesFromUris(['content://m/My%20Photo.jpg', 'content://m/'])).toEqual([
      { localPath: 'content://m/My%20Photo.jpg', relPath: 'My Photo.jpg' },
      { localPath: 'content://m/', relPath: 'file' },
    ]);
    const s = run([{ type: 'filesAdded', files: [{ localPath: 'a', relPath: 'a' }] }, { type: 'fileRemoved', localPath: 'a' }]);
    expect(s.pickedFiles).toEqual([]);
  });

  it('lists every address primary first, falling back to loopback', () => {
    expect(portalAddresses({ ipAddress: '10.0.0.1', ipAddresses: ['10.0.0.2', '10.0.0.1'] })).toEqual(['10.0.0.1', '10.0.0.2']);
    expect(portalAddresses({ ipAddresses: ['10.0.0.2'] })).toEqual(['10.0.0.2']);
    expect(portalAddresses({ ipAddress: '10.0.0.3' })).toEqual(['10.0.0.3']);
    expect(portalAddresses(undefined)).toEqual(['127.0.0.1']);
    expect(portalUrl('10.0.0.1', 80)).toBe('https://10.0.0.1:80');
  });

  it('portalView picks the idle panels, the connecting card or the session', () => {
    expect(portalView(initialPortalState)).toEqual({ isIdle: true, isConnecting: false, isConnected: false });
    expect(portalView(run([{ type: 'connecting' }]))).toMatchObject({ isIdle: false, isConnecting: true });
    expect(portalView(run([{ type: 'pinComputed', pin: '1' }]))).toMatchObject({ isIdle: false, isConnecting: true });
    expect(portalView(run([{ type: 'guestPending', guest: { connId: 'g', pin: '1', remoteAddress: 'a' } }])).isIdle).toBe(false);
    expect(portalView(run([{ type: 'connectionAdmitted', connId: 'c', deviceName: 'd' }])).isConnected).toBe(true);
    expect(portalView(run([{ type: 'fileStarted', index: 0, count: 1, name: 'n', at: 0 }])).isConnected).toBe(true);
  });
});
