import type { LinkApi, PortalFile, PortalPeerFile } from '../../types/link';
import { PORTAL_PORT } from '../../utils/ports';
import { t } from '../../i18n';
import '../../i18n/en/files';

// The file-transfer tool's state. This device can receive (show a QR code, admit guests by PIN), send to another
// device by address, or serve a web page for browsers; once connected both sides offer files to the other. The
// native portal reports all of it as events, and each event becomes one action below.

type SenderPhase = 'idle' | 'connecting' | 'waiting-pin' | 'connected' | 'sending' | 'error';
type PortalStatus = Awaited<ReturnType<NonNullable<LinkApi['getPortalStatus']>>>;

interface PendingGuest {
  connId: string;
  pin: string;
  remoteAddress: string;
  deviceName?: string;
}

/** A file the peer is sending to this device. `startedAt` is when it began (for the speed). */
interface IncomingTransfer {
  connId: string;
  name: string;
  size: number;
  received: number;
  startedAt: number;
}

/** The file this device is sending. `startedAt` is when it began (for the speed). */
interface OutgoingFile {
  index: number;
  count: number;
  name: string;
  startedAt: number;
}

export interface PortalState {
  // Receiving
  receiving: boolean;
  receiveError: string | null;
  /** The desktop receiver stops itself after 10 idle minutes (battery); the panel then says so and offers a restart. */
  stoppedIdle: boolean;
  webMode: boolean;
  port: number;
  pendingGuests: PendingGuest[];
  connectedDevice: { connId: string; deviceName: string } | null;
  /** The admitted connection. A device that dials several addresses at once opens extra connections and drops the
   *  losers; only this one's closing may clear the peer's files. */
  activeConnId: string | null;
  incoming: IncomingTransfer | null;
  receivedPaths: string[];
  // Files offered by this device and by the peer
  pickedFiles: PortalFile[];
  /** Until the running portal has been asked what it already shares, the (still empty) list must not be pushed to
   *  it: that would wipe the files shared before this screen was last closed. */
  stagedReady: boolean;
  peerFiles: PortalPeerFile[];
  downloadingFileId: string | null;
  // Sending
  senderPhase: SenderPhase;
  pin: string | null;
  currentFile: OutgoingFile | null;
  sendProgress: { sent: number; total: number } | null;
  sendError: string | null;
  senderPeerName: string | null;
}

export const initialPortalState: PortalState = {
  receiving: false,
  receiveError: null,
  stoppedIdle: false,
  webMode: false,
  port: PORTAL_PORT,
  pendingGuests: [],
  connectedDevice: null,
  activeConnId: null,
  incoming: null,
  receivedPaths: [],
  pickedFiles: [],
  stagedReady: false,
  peerFiles: [],
  downloadingFileId: null,
  senderPhase: 'idle',
  pin: null,
  currentFile: null,
  sendProgress: null,
  sendError: null,
  senderPeerName: null,
};

export type PortalAction =
  // Receiver lifecycle
  | { type: 'receiveStarting' }
  | { type: 'receiveStarted'; port?: number }
  | { type: 'receiveFailed'; error: string }
  | { type: 'receiveEnded' }
  | { type: 'stoppedIdle' }
  | { type: 'setWebMode'; webMode: boolean }
  | { type: 'statusRestored'; status: PortalStatus }
  | { type: 'stagedReady' }
  // Guests and the hosted connection
  | { type: 'guestPending'; guest: PendingGuest }
  | { type: 'guestResolved'; connId: string }
  | { type: 'connectionAdmitted'; connId: string; deviceName: string }
  | { type: 'connectionClosed'; connId: string }
  | { type: 'hostDisconnected' }
  // Files
  | { type: 'filesAdded'; files: PortalFile[] }
  | { type: 'fileRemoved'; localPath: string }
  | { type: 'peerFilesChanged'; files: PortalPeerFile[] }
  | { type: 'downloadRequested'; fileId: string }
  | { type: 'downloadFailed' }
  | { type: 'transferStarted'; connId: string; name: string; size: number; at: number }
  | { type: 'transferProgress'; connId: string; received: number }
  | { type: 'transferComplete'; connId: string; destPath: string }
  // Sending
  | { type: 'connecting' }
  | { type: 'sendFailed'; error: string }
  | { type: 'pinComputed'; pin: string }
  | { type: 'admitted'; peerName?: string }
  | { type: 'fileStarted'; index: number; count: number; name: string; at: number }
  | { type: 'sendProgress'; sent: number; total: number }
  | { type: 'sendComplete' }
  | { type: 'sendCancelled' }
  | { type: 'senderLeft' }
  | { type: 'portalEnded' }
  | { type: 'portalClosed'; reason: string }
  | { type: 'portalError'; message: string };

const SEND_CONTEXT: ReadonlySet<SenderPhase> = new Set(['connecting', 'waiting-pin', 'sending']);

/** Whether a close reason means the session simply ended (a normal WebSocket close), not that it failed. */
export function isCleanClose(reason: string): boolean {
  return !reason || reason === 'closed' || ['1000', '1001', 'normal', 'clean'].some((word) => reason.includes(word));
}

/** `incomingList` added to `existing`, skipping files already staged (the same file picked twice is listed once). */
export function mergePickedFiles(existing: PortalFile[], incomingList: PortalFile[]): PortalFile[] {
  const existingPaths = new Set(existing.map((f) => f.localPath));
  return [...existing, ...incomingList.filter((f) => !existingPaths.has(f.localPath))];
}

/** Staged entries for content:// URIs (a phone's picker or share sheet), named after their last segment. */
export function filesFromUris(uris: string[]): PortalFile[] {
  return uris.map((u) => ({ localPath: u, relPath: decodeURIComponent(u.split('/').pop() || 'file') }));
}

const withoutGuest = (guests: PendingGuest[], connId: string) => guests.filter((g) => g.connId !== connId);

function restoreStatus(state: PortalState, status: PortalStatus): PortalState {
  const next = { ...state };
  if (status.receiving) next.receiving = true;
  if (status.webMode !== undefined) next.webMode = !!status.webMode;
  if (status.port) next.port = status.port;
  // Take back what the portal is still sharing from before this screen was closed.
  if (Array.isArray(status.stagedFiles) && status.stagedFiles.length > 0 && state.pickedFiles.length === 0) {
    next.pickedFiles = status.stagedFiles.map((f) => ({ localPath: f.localPath, relPath: f.name }));
  }
  if (status.connected) {
    if (status.isHost && status.connId) {
      next.connectedDevice = { connId: status.connId, deviceName: status.peerName || t('files.transfer.peer') };
    } else if (status.sending || !status.isHost) {
      next.senderPhase = 'connected';
      if (status.peerName) next.senderPeerName = status.peerName;
    }
  }
  return next;
}

function receiverReducer(state: PortalState, action: PortalAction): PortalState | null {
  switch (action.type) {
    case 'receiveStarting':
      return { ...state, receiveError: null, stoppedIdle: false };
    case 'receiveStarted':
      return { ...state, receiving: true, port: action.port || state.port };
    case 'receiveFailed':
      return { ...state, receiveError: action.error };
    case 'receiveEnded':
      return { ...state, receiving: false };
    case 'stoppedIdle':
      return { ...state, receiving: false, stoppedIdle: true };
    case 'setWebMode':
      return { ...state, webMode: action.webMode };
    case 'statusRestored':
      return restoreStatus(state, action.status);
    case 'stagedReady':
      return { ...state, stagedReady: true };
    case 'guestPending':
      return { ...state, pendingGuests: [...state.pendingGuests, action.guest] };
    case 'guestResolved':
      return { ...state, pendingGuests: withoutGuest(state.pendingGuests, action.connId) };
    case 'connectionAdmitted':
      return {
        ...state,
        activeConnId: action.connId,
        connectedDevice: { connId: action.connId, deviceName: action.deviceName },
        pendingGuests: withoutGuest(state.pendingGuests, action.connId),
      };
    case 'connectionClosed': {
      const isActive = state.activeConnId === action.connId;
      return {
        ...state,
        connectedDevice: state.connectedDevice?.connId === action.connId ? null : state.connectedDevice,
        pendingGuests: withoutGuest(state.pendingGuests, action.connId),
        activeConnId: isActive ? null : state.activeConnId,
        peerFiles: isActive ? [] : state.peerFiles,
      };
    }
    case 'hostDisconnected':
      return { ...state, connectedDevice: null };
    default:
      return null;
  }
}

function filesReducer(state: PortalState, action: PortalAction): PortalState | null {
  switch (action.type) {
    case 'filesAdded':
      return { ...state, pickedFiles: mergePickedFiles(state.pickedFiles, action.files) };
    case 'fileRemoved':
      return { ...state, pickedFiles: state.pickedFiles.filter((f) => f.localPath !== action.localPath) };
    case 'peerFilesChanged':
      return { ...state, peerFiles: action.files };
    case 'downloadRequested':
      return { ...state, downloadingFileId: action.fileId };
    case 'downloadFailed':
      return { ...state, downloadingFileId: null };
    case 'transferStarted':
      return {
        ...state,
        pendingGuests: withoutGuest(state.pendingGuests, action.connId),
        incoming: { connId: action.connId, name: action.name, size: action.size, received: 0, startedAt: action.at },
      };
    case 'transferProgress':
      return state.incoming?.connId === action.connId
        ? { ...state, incoming: { ...state.incoming, received: action.received } }
        : state;
    case 'transferComplete':
      return {
        ...state,
        incoming: state.incoming?.connId === action.connId ? null : state.incoming,
        downloadingFileId: null,
        receivedPaths: state.receivedPaths.includes(action.destPath) ? state.receivedPaths : [...state.receivedPaths, action.destPath],
      };
    default:
      return null;
  }
}

function senderReducer(state: PortalState, action: PortalAction): PortalState {
  switch (action.type) {
    case 'connecting':
      return { ...state, sendError: null, senderPhase: 'connecting' };
    case 'sendFailed':
      return { ...state, sendError: action.error, senderPhase: 'error' };
    case 'pinComputed':
      return { ...state, pin: action.pin, senderPhase: 'waiting-pin' };
    case 'admitted':
      return { ...state, senderPhase: 'connected', senderPeerName: action.peerName || null };
    case 'fileStarted':
      return {
        ...state,
        senderPhase: 'sending',
        currentFile: { index: action.index, count: action.count, name: action.name, startedAt: action.at },
        sendProgress: null,
      };
    case 'sendProgress':
      return { ...state, sendProgress: { sent: action.sent, total: action.total } };
    case 'sendComplete':
      return { ...state, senderPhase: 'connected', sendProgress: null, currentFile: null };
    case 'sendCancelled':
      return { ...state, senderPhase: 'idle', pin: null, sendProgress: null, currentFile: null };
    case 'senderLeft':
      return { ...state, senderPhase: 'idle', senderPeerName: null };
    case 'portalEnded':
      return { ...state, senderPhase: 'idle', senderPeerName: null, peerFiles: [] };
    case 'portalClosed': {
      const failed = isCleanClose(action.reason)
        ? { senderPhase: 'idle' as const, sendError: null }
        : {
            senderPhase: 'error' as const,
            sendError: action.reason === 'rejected by host' || action.reason === 'blocked' ? t('files.transfer.rejected') : action.reason,
          };
      return { ...state, ...failed, senderPeerName: null, peerFiles: [] };
    }
    case 'portalError':
      // An error while sending belongs to the send; otherwise it is the receiver's.
      return SEND_CONTEXT.has(state.senderPhase)
        ? { ...state, sendError: action.message, senderPhase: 'error' }
        : { ...state, receiveError: action.message };
    default:
      return state;
  }
}

export function portalReducer(state: PortalState, action: PortalAction): PortalState {
  return receiverReducer(state, action) ?? filesReducer(state, action) ?? senderReducer(state, action);
}

/** What the screen shows: the idle panels, a connecting card, or the connected session. */
export function portalView(state: PortalState) {
  const isPendingGuest = state.pendingGuests.length > 0;
  const isWaitingForPin = state.senderPhase === 'waiting-pin';
  const isConnecting = state.senderPhase === 'connecting';
  const isConnected = state.connectedDevice !== null || state.senderPhase === 'connected' || state.senderPhase === 'sending';
  return {
    isConnecting: isWaitingForPin || isConnecting,
    isConnected,
    isIdle: !isConnected && !isPendingGuest && !isWaitingForPin && !isConnecting,
  };
}
