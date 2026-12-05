import { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';

/**
 * Full screen on the desktop: the app window itself goes full screen (covering the taskbar) and the class
 * `link-fullscreen` hides the app's title bar. The browser's own fullscreen request is not used: inside the
 * app window it enlarged the window without resizing the page, leaving a blank strip where the taskbar had
 * been. Left on unmount. The phone already runs the viewer immersive, so there it does nothing.
 */
export function useWindowFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef(false);
  // A window that was maximised before going full screen is maximised again afterwards.
  const wasMaximizedRef = useRef(false);

  const setWindowFullscreen = useCallback(async (on: boolean) => {
    try {
      const appWindow = getCurrentWindow();
      if (on) {
        // A frameless window that goes full screen while maximised keeps its webview at the maximised
        // size, leaving a strip where the taskbar was. Unmaximise first.
        wasMaximizedRef.current = await appWindow.isMaximized();
        if (wasMaximizedRef.current) await appWindow.unmaximize();
        await appWindow.setFullscreen(true);
      } else {
        await appWindow.setFullscreen(false);
        if (wasMaximizedRef.current) await appWindow.maximize();
      }
      document.documentElement.classList.toggle('link-fullscreen', on);
      fullscreenRef.current = on;
      setIsFullscreen(on);
    } catch {
      // Not available (the phone): nothing to change.
    }
  }, []);

  useEffect(() => () => {
    if (fullscreenRef.current) void setWindowFullscreen(false);
  }, [setWindowFullscreen]);

  const toggleFullscreen = useCallback(() => {
    void setWindowFullscreen(!fullscreenRef.current);
  }, [setWindowFullscreen]);

  return { isFullscreen, toggleFullscreen };
}
