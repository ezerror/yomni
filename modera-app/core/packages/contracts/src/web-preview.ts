export interface WebPreviewTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
}
export interface WebPreviewState {
  zoomFactor?: number;
  activeTab?: string;
  tabs?: WebPreviewTab[];
  multipleTabs?: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string;
}
export type WebPreviewCommand =
  | { type: "tab-create" }
  | { type: "tab-select" | "tab-close"; id: string }
  | { type: "tabs-mode"; multiple: boolean }
  | { type: "zoom"; factor: number }
  | { type: "find"; text: string }
  | {
      type:
        | "clear-cache"
        | "clear-cookies"
        | "hard-reload"
        | "devtools"
        | "screenshot";
    }
  | { type: "navigate"; url: string }
  | { type: "back" | "forward" | "reload" | "stop" | "external" | "state" };
export interface WebPreviewApi {
  capture(): Promise<string>;
  command(command: WebPreviewCommand): Promise<WebPreviewState>;
  /** Rectangle relative to the plugin frontend, never the application window. */
  layout(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }): Promise<void>;
  onChanged(listener: (state: WebPreviewState) => void): () => void;
}
