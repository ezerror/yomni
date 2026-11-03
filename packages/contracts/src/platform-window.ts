import type { FrontendServiceTransport } from "./frontend-services";

export const PLATFORM_WINDOW_CONTENT_KIND = "pal.platform-electron.window.view";
export const PLATFORM_MAIN_WINDOW_SLOT = "pal.platform-electron.window.content";

export const PLATFORM_WINDOW_DELIVERY_CONTRACT = {
  contract: "pal.platform.window-delivery",
  apiVersion: 1,
} as const;

export interface PlatformWindowDelivery {
  readonly id: string;
  readonly source: string;
  readonly topic: string;
  readonly payload: unknown;
}

export interface PlatformWindowState {
  readonly maximized: boolean;
  readonly fullscreen: boolean;
  readonly focused: boolean;
  readonly visible: boolean;
}

/** Native window operations are bound to the page's real window by its preload. */
export interface PlatformWindowApi {
  onDelivery(listener: (message: PlatformWindowDelivery) => void): () => void;
  respondDelivery(id: string, result: unknown): Promise<void>;
  input(): Promise<unknown>;
  onInputChanged(listener: (input: unknown) => void): () => void;
  state(): Promise<PlatformWindowState>;
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  restore(): Promise<void>;
  close(): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
  onCloseRequested(listener: () => void): () => void;
  completeClose(choice: "close" | "hide" | "cancel"): Promise<void>;
  setBadgeCount(count: number, description?: string): Promise<void>;
  zoom(): Promise<number>;
  setZoom(value: number): Promise<void>;
  setAppearance(input: {
    backgroundColor: string;
    titleBar: { color: string; symbolColor: string; height?: number };
  }): Promise<void>;
  onChanged(listener: (state: PlatformWindowState) => void): () => void;
}

/** Root frontends receive native primitives and their own declared service handles. */
export interface NativeJumpListGroup {
  /** Omitted preserves a named custom category; tasks use the Windows Tasks area. */
  readonly type?: "custom" | "tasks" | undefined;
  readonly title: string;
  readonly items: readonly {
    readonly title: string;
    readonly description?: string | undefined;
    readonly args: string;
  }[];
}
export interface ApplicationPlatform {
  readonly jumpList: {
    set(groups: readonly NativeJumpListGroup[]): Promise<boolean>;
    clear(): Promise<void>;
  };
  readonly services: FrontendServiceTransport;
  readonly surfaces: import("./plugin-surface").PluginSurfaceApi;
  readonly ui: import("./plugin-ui-host").PluginUiHostApi;
  readonly panelMenu: import("./native-menu").NativeMenuApi;
  readonly tray: import("./platform-tray").PlatformTrayApi;
  readonly overlays: import("./platform-overlays").PlatformOverlaysApi;
  readonly window: PlatformWindowApi;
  readonly browserGuests: {
    attach(id: string, contents: number): Promise<void>;
    list(): Promise<import("./web-preview").BrowserGuestSnapshot>;
    onChanged(
      listener: (
        snapshot: import("./web-preview").BrowserGuestSnapshot,
      ) => void,
    ): () => void;
  };
  readonly clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  readonly dialogs: {
    pickPaths(input: {
      kind: "file" | "directory";
      multiple?: boolean;
      title?: string;
      filters?: readonly { name: string; extensions: readonly string[] }[];
    }): Promise<string[]>;
    saveFile(input: { name: string; bytes: Uint8Array }): Promise<boolean>;
  };
  readonly systemTheme: {
    current(): Promise<"light" | "dark">;
    onChanged(listener: (theme: "light" | "dark") => void): () => void;
  };
  info(): Promise<{ platform: string; version: string; locale: string }>;
}

export const PLATFORM_APPLICATION_CONTRACT = {
  contract: "pal.platform.application",
  apiVersion: 1,
} as const;
export interface PlatformApplicationInfo {
  readonly platform: string;
  readonly arch: string;
  readonly version: string;
  readonly packaged: boolean;
  readonly executable: string;
  readonly resourcesPath: string;
}
