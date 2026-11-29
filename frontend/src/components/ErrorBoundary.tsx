import { Component, type ErrorInfo, type ReactNode } from "react";

/** If a page crashes, show what happened and a Reload button instead of a blank screen
 *  (on an iPhone there is no console to look at). */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Page crashed:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = /Loading chunk|dynamically imported module|Importing a module script failed/i.test(error.message);
    return (
      <div className="h-screen h-svh bg-background text-foreground flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-lg border border-border bg-card p-5 space-y-3">
          <h1 className="text-sm font-bold">{chunk ? "A new version of the dashboard is available" : "This page hit an error"}</h1>
          <p className="text-xs text-muted-foreground break-words">
            {chunk ? "Reload to get the latest version." : error.message || String(error)}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="tap px-4 py-2 rounded-md bg-primary text-primary-foreground text-xs font-bold"
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
