// The non-visual half of the QR scanner: which camera to open, how a frame is decoded, and what a decoded
// code means. Kept apart from ScannerModal.tsx so the component is only layout.
import type { readBarcodes as ReadBarcodes } from 'zxing-wasm/reader';
import { parseToolQr } from '../../utils/qr';
import { link } from '../../bridge/link';

// The decoder every device shares where no system scanner is used (PCs, TVs, phones without Play services): ZXing
// compiled to WebAssembly, far quicker and more tolerant of blur, angle and dense codes than a JavaScript decoder.
// Its .wasm ships inside the app and is loaded from there, never from the internet, and only once a scanner opens.
let decoder: Promise<typeof ReadBarcodes> | null = null;
export function loadDecoder(): Promise<typeof ReadBarcodes> {
  decoder ??= Promise.all([import('zxing-wasm/reader'), import('zxing-wasm/reader/zxing_reader.wasm?url')])
    .then(([zxing, wasm]) => {
      zxing.prepareZXingModule({
        overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasm.default : prefix + path) },
      });
      return zxing.readBarcodes;
    })
    .catch((err) => {
      decoder = null; // let the next frame retry
      throw err;
    });
  return decoder;
}

/** What a scanned code points at: a whole pairing code, a tool's addresses, or a bare host. */
export function extractHost(raw: string): string {
  let host = raw.trim();
  // A pairing code is read whole: its fingerprint and token matter as much as the address.
  if (host.startsWith('linkpair:')) return host;
  if (host.startsWith('link:')) {
    // A tool's code carries the host's key fingerprint and a one-time token. They are handed to the native
    // side, which checks the fingerprint and presents the token when it connects to the host's addresses.
    const verified = parseToolQr(host);
    if (verified) {
      void link.rememberGuestScan(verified.addresses, verified.fingerprint, verified.token).catch(() => {
        // Not remembered: connecting still works, it just asks for the PIN.
      });
      return verified.addresses;
    }
    const parts = host.split(':');
    if (parts.length >= 2) host = parts[1];
  } else if (host.startsWith('http://') || host.startsWith('https://')) {
    try {
      host = new URL(host).hostname;
    } catch {
      host = host.replace(/^(https?:\/\/)?/, '').split('/')[0].split(':')[0];
    }
  }
  return host;
}

// Cameras that are software, not a lens: Link's own virtual camera and the common webcam-emulation drivers,
// matched by the words their names use.
const VIRTUAL_CAMERA = /virtual|\bobs\b|droidcam|iriun|epoccam|ivcam|manycam|xsplit|snap camera|nvidia broadcast|softcam/i;

/** The id of a real camera, or null when none can be told apart yet (names are hidden until camera access is granted). */
async function pickPhysicalCamera(): Promise<string | null> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((d) => d.kind === 'videoinput' && d.label);
    return cameras.find((d) => !VIRTUAL_CAMERA.test(d.label))?.deviceId ?? null;
  } catch {
    return null;
  }
}

// The default is often 640x480, too coarse for a dense pairing code. Ask for 720p and continuous autofocus
// (ignored where unsupported).
function openCamera(deviceId: string | null): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      advanced: [{ focusMode: 'continuous' }],
    } as unknown as MediaTrackConstraints,
  });
}

/**
 * Opens the camera to scan with. On a PC the "default" camera can be a virtual one, such as Link's own
 * phone-as-webcam, which shows the phone's picture and switches the phone's camera on, so a real one is chosen.
 * Device names are only readable once the camera has been allowed, so this is checked up front (no camera
 * opened) and again after the first open for a first run.
 */
export async function openScanCamera(desktop: boolean): Promise<MediaStream> {
  const physicalId = desktop ? await pickPhysicalCamera() : null;
  let stream = await openCamera(physicalId);
  if (desktop && !physicalId && VIRTUAL_CAMERA.test(stream.getVideoTracks()[0]?.label ?? '')) {
    const realId = await pickPhysicalCamera();
    if (realId) {
      stream.getTracks().forEach((track) => track.stop());
      stream = await openCamera(realId);
    }
  }
  return stream;
}

// The parts of the (not yet standard) Shape Detection API the scanner uses.
export interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike;

/** The native BarcodeDetector (hardware-assisted, far more tolerant of blur and angle) where the webview has one. */
export function createDetector(): BarcodeDetectorLike | null {
  const Detector = (window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  try {
    return Detector ? new Detector({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

// Shrinking to 400px made the modules of a long code about a pixel wide.
const MAX_FRAME_DIM = 960;

/** The frame size to decode at: the video's own, scaled down so its longer side is at most MAX_FRAME_DIM. */
export function frameSize(width: number, height: number): { w: number; h: number } {
  if (width <= MAX_FRAME_DIM && height <= MAX_FRAME_DIM) return { w: width, h: height };
  return width > height
    ? { w: MAX_FRAME_DIM, h: Math.round((height * MAX_FRAME_DIM) / width) }
    : { w: Math.round((width * MAX_FRAME_DIM) / height), h: MAX_FRAME_DIM };
}

/** Decodes one video frame through `canvas`; null when the frame holds no readable code. */
export async function decodeFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): Promise<string | null> {
  const readBarcodes = await loadDecoder();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const { w, h } = frameSize(video.videoWidth, video.videoHeight);
  canvas.width = w;
  canvas.height = h;
  ctx.drawImage(video, 0, 0, w, h);
  const found = await readBarcodes(ctx.getImageData(0, 0, w, h), { formats: ['QRCode'], maxNumberOfSymbols: 1, tryInvert: false });
  return found.find((code) => code.isValid)?.text ?? null;
}
