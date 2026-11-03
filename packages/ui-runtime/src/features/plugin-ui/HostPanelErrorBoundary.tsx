import * as React from "react";
import { Button } from "@anypal/ui/primitives";

/** A trusted plugin can fail without unmounting the conversation and app shell. */
export class HostPanelErrorBoundary extends React.Component<
  {
    owner: string;
    locale: string;
    children: React.ReactNode;
    onError?: (error: unknown) => void;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(`Plugin renderer failed (${this.props.owner})`, error);
    this.props.onError?.(error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const zh = this.props.locale.startsWith("zh");
    return (
      <div role="alert">
        <span>
          {zh
            ? "插件内容暂时不可用，其他功能仍可继续使用。"
            : "Plugin content is unavailable. You can continue using the app."}
        </span>{" "}
        <Button
          type="button"
          variant="quiet"
          size="small"
          onClick={() => this.setState({ failed: false })}
        >
          {zh ? "重试" : "Retry"}
        </Button>
      </div>
    );
  }
}
