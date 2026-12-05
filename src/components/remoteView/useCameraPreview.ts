import { useEffect } from 'react';
import type React from 'react';
import { link } from '../../bridge/link';

/** Delay between preview requests while live: about 20 pictures a second. */
const PREVIEW_INTERVAL_MS = 50;

/**
 * Draws the phone camera's preview into `canvasRef` while `live`. Rust places each picture with the current
 * settings; asking for it is what makes Rust produce one, so nothing is encoded once the panel closes or the
 * camera stops. Each request asks only for a picture newer than the one shown.
 */
export function useCameraPreview(canvasRef: React.RefObject<HTMLCanvasElement | null>, live: boolean): void {
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (!canvas || !ctx) return undefined;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!live) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let seq = 0;
    const tick = async () => {
      try {
        const data = await link.cameraPreviewFrame(seq);
        if (data && data.byteLength > 8 && !stopped) {
          seq = Number(new DataView(data).getBigUint64(0, true));
          const bitmap = await createImageBitmap(new Blob([data.slice(8)], { type: 'image/jpeg' }));
          if (!stopped) ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          bitmap.close();
        }
      } catch {
        /* a missed picture is simply replaced by the next one */
      }
      if (!stopped) timer = setTimeout(tick, PREVIEW_INTERVAL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [canvasRef, live]);
}
