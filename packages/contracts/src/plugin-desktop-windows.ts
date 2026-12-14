export interface PluginDesktopWindowOptions {
  /** Defaults to a non-focusable overlay. Apps get a normal, resizable desktop window. */
  presentation?: "overlay" | "app";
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
