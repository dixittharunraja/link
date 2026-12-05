import React from 'react';
import { appendLog } from '../../utils/logStore';
import { t } from '../../i18n';
import './app.css';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** When this changes (the active tab, say) a caught error is cleared and the children are tried again. */
  resetKey?: string;
  /** Fills the whole window, for the boundary around the entire app. */
  fullScreen?: boolean;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches a render error (or a lazily loaded chunk that failed to load) so it shows a way out instead of
 * a blank window. "Try again" re-renders the children; "Reload" restarts the UI (the native side keeps
 * running). Both are real buttons, and the first takes focus, so a TV remote's D-pad reaches them.
 */
export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
    appendLog(`UI error: ${error.message}`);
  }

  componentDidUpdate(prev: ErrorBoundaryProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  private retry = () => this.setState({ error: null });

  private reload = () => window.location.reload();

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className={this.props.fullScreen ? 'app-error app-error-full' : 'app-error'}>
        <h2 className="app-error-title">{t('common.errorTitle')}</h2>
        <div className="app-error-body">{error.message || t('common.errorBody')}</div>
        <div className="app-error-actions">
          <button autoFocus onClick={this.retry} type="button" className="app-error-btn">{t('common.retry')}</button>
          <button onClick={this.reload} type="button" className="app-error-btn">{t('common.reload')}</button>
        </div>
      </div>
    );
  }
}
