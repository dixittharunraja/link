import React, { ReactNode } from 'react';
import { LucideIcon } from 'lucide-react';
import './shared-cards.css';

interface PageHeaderProps {
  title: string;
  icon?: LucideIcon | React.ElementType;
  /** Controls shown at the end of the header (a device switcher, say). */
  children?: ReactNode;
  className?: string;
}

/** A page's level-one heading with its icon, and optional controls beside it. */
const PageHeader: React.FC<PageHeaderProps> = ({ title, icon: Icon, children, className = '' }) => (
  <div className={`page-header-container shc-page-header ${className}`}>
    <div className="shc-page-heading">
      {Icon && (
        <div className="shc-page-icon">
          <Icon aria-hidden="true" size={20} strokeWidth={2.2} />
        </div>
      )}
      <h1 className="shc-page-title">{title}</h1>
    </div>

    {children && <div className="shc-page-actions">{children}</div>}
  </div>
);

export default PageHeader;
