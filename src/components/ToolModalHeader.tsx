import React from 'react';
import { ModalCloseButton } from './DialogCard';
import './dialogs/dialogs.css';

// Its own module so App.tsx can show the Walkie Talkie header without pulling the lazily loaded ToolsTab chunk.
// `titleId` lets the surrounding dialog name itself after this heading (aria-labelledby).
export const ToolModalHeader: React.FC<{ title: string; onClose: () => void; titleId?: string }> = ({ title, onClose, titleId }) => (
  <div className="dlg-tool-head">
    <h2 id={titleId} className="truncate dlg-tool-title" title={title}>
      {title}
    </h2>
    <ModalCloseButton onClose={onClose} />
  </div>
);
