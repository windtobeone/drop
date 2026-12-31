import React from 'react';
import { RefreshCw, XCircle } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '页面发生未预期异常',
    };
  }

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-bg-canvas text-text-primary flex items-center justify-center p-6">
        <div className="hig-card max-w-md w-full space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-md bg-destructive-subtle text-destructive-text flex items-center justify-center shrink-0">
              <XCircle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="hig-section-title">页面渲染出现异常</h1>
              <p className="hig-caption mt-1 break-words">{this.state.message}</p>
            </div>
          </div>
          <div className="hig-actions">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="hig-btn"
              data-variant="primary"
              data-size="md"
            >
              <RefreshCw className="w-4 h-4" />
              刷新页面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
