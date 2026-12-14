import { Component, type ErrorInfo, type ReactNode } from "react";
import { lastReaderError, recordReaderError, type ReaderErrorRecord } from "./errorLog";

interface Props {
  children: ReactNode;
  onError?: () => void;
}
interface State { error: Error | null; details: ReaderErrorRecord | null }

/** Keeps a reader render failure from turning the whole window into a blank frame. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, details: null };

  static getDerivedStateFromError(error: Error): State {
    return { error, details: lastReaderError() };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const details = recordReaderError(error, info.componentStack ?? "");
    this.setState({ details });
    this.props.onError?.();
  }

  render() {
    if (!this.state.error) return this.props.children;
    const details = this.state.details;
    return (
      <div className="reader-crash" role="alert">
        <div>
          <h1>This view stopped responding</h1>
          <p>Your document and notes are still saved. Reload the reader to continue.</p>
          {details && (
            <>
              <p className="reader-crash-error">{details.message}</p>
              <pre className="reader-crash-detail">{details.stack || details.componentStack || details.message}</pre>
              <button className="btn small" onClick={() => {
                try { void navigator.clipboard?.writeText(JSON.stringify(details, null, 2)); } catch { /* Clipboard may be blocked. */ }
              }}>Copy error details</button>
            </>
          )}
          <div className="reader-crash-actions">
            <button className="btn primary" onClick={() => window.location.reload()}>Reload reader</button>
            <button className="btn" onClick={() => this.setState({ error: null, details: null })}>Try again</button>
          </div>
        </div>
      </div>
    );
  }
}
