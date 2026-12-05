import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { RemoteControlInput, RemoteControlSignal } from '../../types/link';
import { useLatestRef } from './useLatestRef';
import { initialStreamState, outgoingSignal, REFUSALS, streamReducer } from './streamState';
import { link } from '../../bridge/link';

// Asked only for a session over the internet; matches STUN in core/internet.rs.
const STUN_URL = 'stun:stun.cloudflare.com:3478';

/** How often an unanswered request is repeated, and when the viewer stops waiting. */
const REQUEST_RETRY_MS = 4000;
const REQUEST_GIVE_UP_MS = 45000;
/** How often the video is checked for progress, and how long it may stand still before a restart. */
const STALL_CHECK_MS = 2000;
const STALL_LIMIT_MS = 6000;

interface Options {
  deviceId: string;
  secondScreen: boolean;
  /** The host's connection state from App.tsx's peers map, so the viewer can resume after a drop. */
  hostConnected: boolean | undefined;
  /** The host ended or refused the session for good. */
  onEnded: () => void;
}

// A screen is only useful live: ask the browser to show frames the moment they arrive instead of holding
// them in its playout buffer to smooth out jitter on a local network.
function disableJitterBuffer(receiver: RTCRtpReceiver): void {
  try {
    const r = receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number };
    if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0;
    if ('playoutDelayHint' in r) r.playoutDelayHint = 0;
  } catch {
    // Not supported by this WebView: playback just keeps its default buffering.
  }
}

/**
 * The receiving end of a remote screen: asks the host to share, answers its WebRTC offer, shows the stream
 * in `videoRef`, and restarts it when it stops, stalls or the host drops off and comes back.
 */
export function useViewerStream({ deviceId, secondScreen, hostConnected, onEnded }: Options) {
  const [state, dispatch] = useReducer(streamReducer, initialStreamState);
  const { attempt } = state;
  const videoRef = useRef<HTMLVideoElement>(null);
  const onEndedRef = useLatestRef(onEnded);
  const hasReceivedFrame = useRef(false);
  // When the stream last showed movement.
  const lastProgressRef = useRef(Date.now());
  // Repeated requests stop once the host refuses (denied, removed) or the viewer gives up waiting.
  const retryAllowedRef = useRef(true);

  const sendInput = useCallback((input: RemoteControlInput) => {
    link.sendRemoteControlInput(deviceId, input).catch(() => {
      // A lost input is replaced by the next one; the stream state shows a dropped connection.
    });
  }, [deviceId]);

  const sendSignal = useCallback((signal: RemoteControlSignal) => {
    const screen = { width: window.screen.width, height: window.screen.height, ratio: window.devicePixelRatio || 1 };
    link.sendRemoteControlSignal(deviceId, outgoingSignal(signal, secondScreen, screen)).catch(() => {
      // An unanswered request is repeated below; other signals are re-sent by the host's own retries.
    });
  }, [deviceId, secondScreen]);

  // The host stopped sharing (or the stream froze): drop the dead connection and ask again, instead of
  // leaving the last frame on screen as if it were live.
  const restartStream = useCallback(() => {
    hasReceivedFrame.current = false;
    lastProgressRef.current = Date.now();
    retryAllowedRef.current = true;
    dispatch({ type: 'restart' });
  }, []);

  // WebRTC receiver: the host sends an offer (over the control channel, or the guest socket for an unpaired
  // host; bridge.ts routes either way), this side answers, and the video arrives as a track.
  useEffect(() => {
    let pc: RTCPeerConnection | null = null;
    // A tap that turns the sound on, waiting for the user's next touch; removed if the viewer goes first.
    let pendingUnmute: (() => void) | null = null;

    const unmuteOnNextTouch = (video: HTMLVideoElement) => {
      video.muted = true;
      void video.play().catch(() => {});
      const unmute = () => {
        pendingUnmute = null;
        video.muted = false;
        void video.play().catch(() => {});
      };
      if (pendingUnmute) window.removeEventListener('pointerdown', pendingUnmute);
      pendingUnmute = unmute;
      window.addEventListener('pointerdown', unmute, { once: true });
    };

    try {
      // On the same network no STUN server, which would also leak session starts; see answerOffer.
      pc = new RTCPeerConnection({ iceServers: [] });
      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        const { candidate, sdpMid, sdpMLineIndex } = event.candidate;
        sendSignal({ type: 'webrtc_candidate', candidate: { candidate, sdpMid, sdpMLineIndex } });
      };
      pc.ontrack = (event) => {
        disableJitterBuffer(event.receiver);
        const video = videoRef.current;
        const stream = event.streams?.[0];
        if (!stream || !video) return;
        video.srcObject = stream;
        // The PC's sound arrives with the picture. The element starts muted so playback may begin on its
        // own; once there is sound to play, turn it on. A browser that still wants a tap first gets it on
        // the next touch.
        if (event.track.kind === 'audio') {
          video.muted = false;
          video.play().catch(() => unmuteOnNextTouch(video));
        }
        hasReceivedFrame.current = true;
        dispatch({ type: 'connected' });
      };
    } catch (e) {
      console.warn('[RemoteControlViewer] WebRTC initialization failed:', e);
    }

    const answerOffer = async (peer: RTCPeerConnection, sdp: string | undefined) => {
      // A host that offers a public address (it asked STUN, so it reaches us over the internet) gets one
      // from this side too, so the two can find a direct path through their routers.
      if (sdp?.includes(' typ srflx')) peer.setConfiguration({ iceServers: [{ urls: STUN_URL }] });
      await peer.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp }));
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      sendSignal({ type: 'webrtc_answer', sdp: answer.sdp });
    };

    // Signalling from the host: offers, candidates and session state.
    const unsubscribe = link.onRemoteControlSignal((srcId, signal) => {
      if (srcId !== deviceId || !signal) return;
      const refusal = REFUSALS[signal.type];
      if (signal.type === 'stopped') {
        restartStream();
      } else if (signal.type === 'ended') {
        // The host removed this viewer on purpose: do not ask again.
        retryAllowedRef.current = false;
        onEndedRef.current();
      } else if (refusal) {
        retryAllowedRef.current = false;
        dispatch({ type: 'failed', error: refusal });
      } else if (signal.type === 'stop' || signal.type === 'kicked') {
        dispatch({ type: 'failed', error: signal.type === 'kicked' ? 'remote.view.kicked' : 'remote.view.hostEnded' });
        onEndedRef.current();
      } else if (signal.type === 'webrtc_offer' && pc) {
        answerOffer(pc, signal.sdp).catch((err) => console.error('[RemoteControlViewer] SDP Offer handling error:', err));
      } else if (signal.type === 'webrtc_candidate' && pc && signal.candidate) {
        pc.addIceCandidate(new RTCIceCandidate(signal.candidate)).catch((err) =>
          console.warn('[RemoteControlViewer] Add ICE Candidate error:', err),
        );
      }
    });

    return () => {
      unsubscribe?.();
      if (pendingUnmute) window.removeEventListener('pointerdown', pendingUnmute);
      pc?.close();
    };
  }, [deviceId, sendSignal, attempt, restartStream, onEndedRef]);

  // Asks the host to start sharing (which shows its capture consent prompt). The host can miss the first
  // request (app in the background, handler not ready), so it is repeated until the stream arrives or the
  // viewer gives up.
  useEffect(() => {
    sendSignal({ type: 'request' });
    const retry = setInterval(() => {
      if (retryAllowedRef.current && !hasReceivedFrame.current) sendSignal({ type: 'request' });
    }, REQUEST_RETRY_MS);
    const giveUp = setTimeout(() => {
      if (hasReceivedFrame.current) return;
      retryAllowedRef.current = false;
      dispatch({ type: 'failed', error: 'remote.view.noResponse' });
    }, REQUEST_GIVE_UP_MS);
    return () => {
      clearInterval(retry);
      clearTimeout(giveUp);
    };
  }, [deviceId, sendSignal, attempt]);

  // Detects a stream that stalls without a signal (sharing stopped from the phone's indicator, a dropped
  // link): video time not advancing for a few seconds restarts the stream. Runs only while this viewer is open.
  useEffect(() => {
    let lastVideoTime = -1;
    const watch = setInterval(() => {
      if (!hasReceivedFrame.current) return;
      const video = videoRef.current;
      if (video?.srcObject && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        lastProgressRef.current = Date.now();
      }
      if (Date.now() - lastProgressRef.current > STALL_LIMIT_MS) restartStream();
    }, STALL_CHECK_MS);
    return () => clearInterval(watch);
  }, [restartStream]);

  // Resumes when the host reconnects. Connection state comes from App.tsx, which already tracks it for
  // every peer.
  const wasHostConnected = useRef(hostConnected);
  useEffect(() => {
    if (hostConnected === false && wasHostConnected.current !== false) {
      hasReceivedFrame.current = false;
      dispatch({ type: 'hostLost' });
    } else if (hostConnected === true && wasHostConnected.current === false) {
      dispatch({ type: 'hostBack' });
      sendSignal({ type: 'request' });
    }
    wasHostConnected.current = hostConnected;
  }, [hostConnected, sendSignal]);

  return { state, videoRef, sendInput, sendSignal };
}
