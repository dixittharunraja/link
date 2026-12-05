import { useEffect, useState } from 'react';
import { IS_ANDROID } from '../utils/platform';
import { link as linkApi } from '../bridge/link';


/**
 * Files shared to "File Transfer (Link)" from another app: opens the Tools tab (`openTools`) so the File
 * Transfer tool shows them staged, exactly as if they had been picked there.
 */
export function useSharedFiles(openTools: (tab: string) => void) {
  const [sharedFiles, setSharedFiles] = useState<string[]>([]);
  useEffect(() => {
    if (!IS_ANDROID) return;
    const take = () => {
      Promise.resolve(linkApi.takePendingSharedFiles())
        .then((uris) => {
          if (uris && uris.length > 0) {
            setSharedFiles(uris);
            openTools('tools');
          }
        })
        .catch(() => {});
    };
    take();
    return linkApi.onSharedFiles(take);
  }, [openTools]);
  return { sharedFiles, setSharedFiles };
}
