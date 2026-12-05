import { RTC_CONFIG } from './walkieTypes';

interface PeerHandlers {
  onIce: (candidate: RTCIceCandidateInit) => void;
  onStream: (stream: MediaStream) => void;
  /** Called when the connection failed or was closed. */
  onGone?: () => void;
}

/** A peer connection wired to the session's handlers. The caller registers it before negotiating, so
 *  ICE candidates that arrive early find it. */
export function createPeer({ onIce, onStream, onGone }: PeerHandlers): RTCPeerConnection {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  pc.onicecandidate = (e) => {
    if (e.candidate) onIce(e.candidate.toJSON());
  };
  // e.streams is empty when the sender signalled no msid, so wrap the bare track.
  pc.ontrack = (e) => onStream(e.streams[0] || new MediaStream([e.track]));
  if (onGone) {
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') onGone();
    };
  }
  return pc;
}

const localSdp = (pc: RTCPeerConnection, fallback: RTCSessionDescriptionInit): RTCSessionDescriptionInit =>
  pc.localDescription ? pc.localDescription.toJSON() : { type: fallback.type, sdp: fallback.sdp };

/** Coordinator: offers a member its mix and asks for its mic. */
export async function offerMix(pc: RTCPeerConnection, mix: MediaStream): Promise<RTCSessionDescriptionInit> {
  // An explicit sendrecv transceiver rather than addTrack(): some WebView builds negotiated the
  // implicit transceiver one-way, so the member's mic never arrived here.
  mix.getAudioTracks().forEach((t) => pc.addTransceiver(t, { direction: 'sendrecv', streams: [mix] }));
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  return localSdp(pc, offer);
}

/** Participant: answers the coordinator's offer, sending the local mic. */
export async function answerWithMic(
  pc: RTCPeerConnection,
  offer: RTCSessionDescriptionInit,
  mic: MediaStream | null,
): Promise<RTCSessionDescriptionInit> {
  // The stream argument puts an msid in the SDP; without it the coordinator's ontrack gets an
  // empty e.streams. Added before setRemoteDescription so the offer's audio m-line pairs with
  // this transceiver instead of creating a second one.
  if (mic) {
    for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
  }
  await pc.setRemoteDescription(offer);
  // If the browser matched the offer to a recvonly transceiver, force any transceiver carrying
  // a local track to sendrecv so the answer advertises sending.
  for (const t of pc.getTransceivers()) {
    if (t.sender.track && t.direction === 'recvonly') t.direction = 'sendrecv';
  }
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  return localSdp(pc, answer);
}
