import { vi } from 'vitest';

/**
 * Minimal stand-ins for the browser media stack (getUserMedia, Web Audio, WebRTC) that jsdom lacks. They
 * record what the code under test does and let a test drive the callbacks (ontrack, onicecandidate, ...).
 */

class FakeTrack {
  enabled = true;
  readonly stop = vi.fn();
  constructor(readonly kind: 'audio' | 'video' = 'audio') {}
}

export class FakeMediaStream {
  readonly tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = [new FakeTrack()]) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

class FakeAudioNode {
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
}

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state: 'running' | 'suspended' | 'closed' = 'running';
  readonly resume = vi.fn(() => Promise.resolve());
  readonly close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  readonly sources: FakeAudioNode[] = [];
  readonly destinations: (FakeAudioNode & { stream: FakeMediaStream })[] = [];
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  createMediaStreamSource() {
    const node = new FakeAudioNode();
    this.sources.push(node);
    return node;
  }
  createMediaStreamDestination() {
    const node = Object.assign(new FakeAudioNode(), { stream: new FakeMediaStream() });
    this.destinations.push(node);
    return node;
  }
}

interface Description {
  type: string;
  sdp?: string;
}

export class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  onicecandidate: ((e: { candidate: { toJSON: () => unknown } | null }) => void) | null = null;
  ontrack: ((e: { streams: FakeMediaStream[]; track: FakeTrack }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState = 'new';
  localDescription: (Description & { toJSON: () => Description }) | null = null;
  remoteDescription: Description | null = null;
  readonly transceivers: { sender: { track: FakeTrack | null }; direction: string }[] = [];
  readonly addTransceiver = vi.fn((track: FakeTrack, init?: { direction?: string }) => {
    this.transceivers.push({ sender: { track }, direction: init?.direction ?? 'sendrecv' });
  });
  readonly addTrack = vi.fn((track: FakeTrack) => {
    this.transceivers.push({ sender: { track }, direction: 'recvonly' });
  });
  readonly createOffer = vi.fn(() => Promise.resolve({ type: 'offer', sdp: 'offer-sdp' }));
  readonly createAnswer = vi.fn(() => Promise.resolve({ type: 'answer', sdp: 'answer-sdp' }));
  readonly setLocalDescription = vi.fn((d: Description) => {
    this.localDescription = { ...d, toJSON: () => ({ type: d.type, sdp: d.sdp }) };
    return Promise.resolve();
  });
  readonly setRemoteDescription = vi.fn((d: Description) => {
    this.remoteDescription = d;
    return Promise.resolve();
  });
  readonly addIceCandidate = vi.fn(() => Promise.resolve());
  readonly close = vi.fn(() => {
    this.connectionState = 'closed';
  });
  constructor(readonly config?: unknown) {
    FakePeerConnection.instances.push(this);
  }
  getTransceivers() {
    return this.transceivers;
  }
  /** Simulates the remote side's audio arriving. */
  emitTrack(stream: FakeMediaStream | null = new FakeMediaStream()) {
    this.ontrack?.({ streams: stream ? [stream] : [], track: new FakeTrack() });
  }
  emitIce(candidate: unknown) {
    this.onicecandidate?.({ candidate: { toJSON: () => candidate } });
    this.onicecandidate?.({ candidate: null });
  }
  setState(state: string) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

export interface MediaFakes {
  getUserMedia: ReturnType<typeof vi.fn>;
}

/**
 * Installs the fakes as globals for one test file. Call from beforeEach; vi.unstubAllGlobals() in afterEach
 * removes them again.
 */
export function installMediaFakes(): MediaFakes {
  FakeAudioContext.instances = [];
  FakePeerConnection.instances = [];
  const getUserMedia = vi.fn(() => Promise.resolve(new FakeMediaStream()));
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal('RTCIceCandidate', class {
    constructor(readonly init: unknown) {}
  });
  vi.stubGlobal('MediaStream', FakeMediaStream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices: vi.fn(() => Promise.resolve([])) },
  });
  // jsdom does not play media; the code only needs play() to return a promise.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  return { getUserMedia };
}
