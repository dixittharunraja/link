import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { createDetector, decodeWithJsQR, extractHost, loadJsQR, openScanCamera, type BarcodeDetectorLike } from './qrScan';
import { link } from '../../bridge/link';

// Some devices have BarcodeDetector but never find anything with it (its model is missing or not downloaded
// yet), and it does not say so. After this many empty frames jsQR takes every other one.
const DETECTOR_GRACE_FRAMES = 30;
const FRAME_DELAY_MS = 40;

async function requestCameraPermission(): Promise<void> {
  const api = link;
  if (!api.isMobile) return;
  const requestFn = api.requestPermissions || api.requestMobilePermission;
  if (!requestFn) return;
  try {
    await requestFn('camera');
  } catch (err) {
    console.error('Failed to request camera permission:', err);
  }
}

/**
 * Runs the camera and decodes frames while `open` is true, calling `onDecoded` once with the first code found.
 * The camera stops when the scanner closes or unmounts. Frames are scanned one at a time, never overlapping,
 * and only while the scanner is open.
 */
export function useQrScanner(open: boolean, onDecoded: (host: string) => void, onClose: () => void) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  // The camera runs for as long as the scanner is open; the callbacks are read through refs so a parent
  // re-render does not stop and restart it.
  const onDecodedRef = useRef(onDecoded);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onDecodedRef.current = onDecoded;
    onCloseRef.current = onClose;
  }, [onDecoded, onClose]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scanLoop = (initial: BarcodeDetectorLike | null) => {
      let detector = initial;
      let emptyDetections = 0;
      const readFrame = async (video: HTMLVideoElement, canvas: HTMLCanvasElement): Promise<string | null> => {
        const useDetector = detector && (emptyDetections < DETECTOR_GRACE_FRAMES || emptyDetections % 2 === 0);
        if (detector) emptyDetections++;
        if (useDetector && detector) {
          try {
            const found = await detector.detect(video);
            return found[0]?.rawValue ?? null;
          } catch {
            detector = null; // unsupported here: use jsQR from the next frame on
            return null;
          }
        }
        return decodeWithJsQR(video, canvas);
      };
      const tick = async () => {
        if (cancelled) return;
        try {
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
            const text = await readFrame(video, canvas);
            const host = text && !cancelled ? extractHost(text) : '';
            if (host) {
              onDecodedRef.current(host);
              return;
            }
          }
        } catch (err) {
          console.error('QR scan frame failed:', err);
        }
        if (!cancelled) timer = setTimeout(tick, FRAME_DELAY_MS);
      };
      timer = setTimeout(tick, FRAME_DELAY_MS);
    };

    const start = async () => {
      await requestCameraPermission();
      setCameraReady(false);
      try {
        const opened = await openScanCamera(!link.isMobile);
        if (cancelled) {
          opened.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = opened;
        const video = videoRef.current;
        if (video) {
          video.srcObject = opened;
          video.setAttribute('playsinline', 'true');
          // play() rejects when the scanner closes before the first frame; onPlay marks it ready otherwise.
          void video.play()?.catch(() => {});
        }
        const detector = createDetector();
        // Start fetching the fallback decoder now so the first frames are not held up by it.
        if (!detector) void loadJsQR().catch(() => {});
        scanLoop(detector);
      } catch (err) {
        console.error('Failed to access camera:', err);
        alert(t('common.qr.cameraFailed', { reason: errorMessage(err) }));
        onCloseRef.current();
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      setCameraReady(false);
    };
  }, [open]);

  return { videoRef, canvasRef, cameraReady, onVideoPlay: () => setCameraReady(true) };
}
