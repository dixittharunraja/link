/** One member's part of the coordinator's mixing graph. */
interface MemberAudio {
  /** The member's voice, fed into every other member's mix. */
  source: MediaStreamAudioSourceNode | null;
  /** The member's own mix: everyone but themselves. */
  dest: MediaStreamAudioDestinationNode;
  /** How the coordinator hears the member. In Chromium (WebView2 and Android WebView) a
   *  MediaStreamAudioSourceNode built from a remote WebRTC stream renders silence unless the stream is
   *  also attached to a media element, so this element is also what makes `source` carry samples. */
  monitorEl: HTMLAudioElement | null;
}

function createPlayer(stream: MediaStream, volume: number): HTMLAudioElement {
  const el = document.createElement('audio');
  el.autoplay = true;
  el.setAttribute('playsinline', '');
  el.volume = volume;
  el.srcObject = stream;
  document.body.appendChild(el);
  el.play().catch(() => {});
  return el;
}

function removePlayer(el: HTMLAudioElement | null): void {
  if (!el) return;
  el.srcObject = null;
  el.remove();
}

/**
 * The session's audio. On the coordinator it is a Web Audio graph that gives each member a mix of every
 * voice except their own; on a participant it is one <audio> element playing the coordinator's mix.
 * Volume applies to the incoming voices only; the system volume and other sounds are untouched.
 */
export class WalkieMixer {
  private ctx: AudioContext | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private readonly members = new Map<string, MemberAudio>();
  private inboundEl: HTMLAudioElement | null = null;
  private volume = 1;

  private context(): AudioContext {
    if (!this.ctx) {
      this.ctx = new ((window.AudioContext || window.webkitAudioContext) as typeof AudioContext)();
    }
    // A context can start or fall back into 'suspended' (user-gesture gating, auto-suspend on
    // silence) and connecting nodes does not resume it, but it still drives the per-member mixes.
    this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  /** Coordinator: the local mic goes into every member's mix. */
  startMic(stream: MediaStream): void {
    this.micSource = this.context().createMediaStreamSource(stream);
  }

  /** Coordinator: a new member's mix, made of every existing voice plus the local mic. Returns the
   *  stream to send them. */
  addMember(id: string): MediaStream {
    const dest = this.context().createMediaStreamDestination();
    for (const entry of this.members.values()) entry.source?.connect(dest);
    this.micSource?.connect(dest);
    this.members.set(id, { source: null, dest, monitorEl: null });
    return dest.stream;
  }

  /** Coordinator: a member's voice arrived. It is played here and fed into every other member's mix,
   *  never the member's own. */
  memberVoice(id: string, stream: MediaStream): void {
    const entry = this.members.get(id);
    // The member left before its audio arrived: nothing to wire, and an element would be orphaned.
    if (!entry || !this.ctx) return;
    this.ctx.resume().catch(() => {});
    entry.monitorEl = createPlayer(stream, this.volume);
    const source = this.ctx.createMediaStreamSource(stream);
    entry.source = source;
    for (const [otherId, other] of this.members) {
      if (otherId !== id) source.connect(other.dest);
    }
  }

  /** Coordinator: tears down one member's nodes. */
  removeMember(id: string): void {
    const entry = this.members.get(id);
    if (!entry) return;
    try { entry.source?.disconnect(); } catch { /* already disconnected */ }
    try { entry.dest.disconnect(); } catch { /* already disconnected */ }
    removePlayer(entry.monitorEl);
    this.members.delete(id);
  }

  /** Participant: plays the coordinator's mix. */
  playInbound(stream: MediaStream): void {
    if (!this.inboundEl) {
      this.inboundEl = createPlayer(stream, this.volume);
      return;
    }
    this.inboundEl.srcObject = stream;
    this.inboundEl.play().catch(() => {});
  }

  setVolume(volume: number): void {
    this.volume = volume;
    for (const entry of this.members.values()) {
      if (entry.monitorEl) entry.monitorEl.volume = volume;
    }
    if (this.inboundEl) this.inboundEl.volume = volume;
  }

  /** Stops all playback and closes the audio graph; the mixer can be reused for a new session. */
  close(): void {
    for (const entry of this.members.values()) removePlayer(entry.monitorEl);
    this.members.clear();
    this.micSource?.disconnect();
    this.micSource = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    removePlayer(this.inboundEl);
    this.inboundEl = null;
  }
}
