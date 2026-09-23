import { Component, type ReactNode } from "react";

/** Only the extension surface is replaced on render failure; the chat remains mounted. */
export class PanelBoundary extends Component<
  { children: ReactNode; fallback: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p role="alert">{this.props.fallback}</p>
    ) : (
      this.props.children
    );
  }
}
