import React from 'react';
import type { LucideIcon } from 'lucide-react';

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  /** What to do next, in a sentence. */
  hint?: React.ReactNode;
  /** An optional button or link that does that next step. */
  action?: React.ReactNode;
  /** 'error' colours the icon and announces the message to screen readers. */
  tone?: 'neutral' | 'error';
}

/** The one look for "nothing here yet" and "could not load" across the tabs, with a next step. */
const EmptyState: React.FC<EmptyStateProps> = ({ icon: Icon, title, hint, action, tone = 'neutral' }) => (
  <div className={`empty-state${tone === 'error' ? ' empty-state-error' : ''}`} role={tone === 'error' ? 'alert' : undefined}>
    {Icon && <Icon size={32} aria-hidden="true" className="empty-state-icon" />}
    <div className="empty-state-title">{title}</div>
    {hint && <div className="empty-state-hint">{hint}</div>}
    {action && <div className="empty-state-action">{action}</div>}
  </div>
);

export default EmptyState;
