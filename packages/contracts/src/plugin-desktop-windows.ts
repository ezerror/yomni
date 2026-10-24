export type PluginDesktopActivity =
  "idle" | "running" | "waiting" | "failed" | "review";

export interface PluginDesktopWindowOptions {
  id: string;
  title: string;
  /** Self-contained document: inline scripts/styles and data images only. */
  html: string;
  width: number;
  height: number;
}

export interface PluginDesktopWindow {
  update(data: unknown): Promise<void>;
  close(): Promise<void>;
  onMessage(listener: (message: unknown) => void): () => void;
}

/** Owner-bound desktop windows; resources are revoked on plugin deactivation. */
export interface PluginDesktopWindowsApi {
  open(options: PluginDesktopWindowOptions): Promise<PluginDesktopWindow>;
}
