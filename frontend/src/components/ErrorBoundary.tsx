import { Component, type ReactNode } from "react";
import { Alert, Button } from "./ui";

/** Keeps a page that fails to draw from taking the navigation down with it. Give it a
 *  `key` for the page, so moving to another one starts clean. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state: { message: string | null } = { message: null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : "Unknown error" };
  }

  render() {
    if (this.state.message === null) return this.props.children;
    return (
      <div className="p-6">
        <Alert
          tone="danger"
          title="This page could not be displayed"
          action={<Button size="sm" onClick={() => window.location.reload()}>Reload</Button>}
        >
          <p>Saved plans, runs and results are not affected.</p>
          <p className="font-mono text-label">{this.state.message}</p>
        </Alert>
      </div>
    );
  }
}
