import React from 'react';
import { t } from '../../i18n';
import type { ToolDef } from './toolList';
import './tools.css';

interface ToolCardProps {
  tool: ToolDef;
  active: boolean;
  onOpen: () => void;
}

/** One tile on the Tools page: a real button (so the D-pad and keyboard reach it) named by the tool and,
 *  while it has a live session, marked active. Its blurb is its description. */
const ToolCard: React.FC<ToolCardProps> = ({ tool, active, onOpen }) => {
  const Icon = tool.icon;
  const descId = `tool-desc-${tool.id}`;
  return (
    <div role="listitem" className="tab-tools-item">
      <button
        type="button"
        className="card tab-tool-card"
        onClick={onOpen}
        aria-describedby={descId}
      >
        {/* The icon in a tinted tile with the name beside it, as the device rows do. */}
        <div className="tab-tool-head">
          <span className="tab-tool-tile" aria-hidden="true">
            <Icon size={20} strokeWidth={2.2} className="tab-tool-icon" />
          </span>
          {/* The button's name: the title it shows, and "(active)" for screen readers while a session runs. */}
          <div className="card-title tab-tool-title">
            {t(tool.title)}
            {active && ' '}
            {active && <span className="sr-only">{t('tools.activeSuffix')}</span>}
          </div>
        </div>
        {/* A live session: a green dot in the corner, outside the flow so it never moves anything. The
            button's name already says "(active)" for screen readers. */}
        {active && <span className="tab-tool-live" title={t('tools.activeHint')} aria-hidden="true" />}
        {/* Read as the description (aria-describedby), not as part of the name, which is the tool's title. */}
        <div id={descId} className="tab-tool-desc" aria-hidden="true">
          {t(tool.description)}
        </div>
      </button>
    </div>
  );
};

export default ToolCard;
