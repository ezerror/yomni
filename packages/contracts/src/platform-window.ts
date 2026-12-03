import type { FrontendServiceTransport } from "./frontend-services";

export const PLATFORM_WINDOW_CONTENT_KIND =
  "yomni.platform-electron.window.view";
export const PLATFORM_MAIN_WINDOW_SLOT =
  "yomni.platform-electron.window.content";

export const PLATFORM_WINDOW_DELIVERY_CONTRACT = {
  contract: "yomni.platform.window-delivery",
  apiVersion: 1,
} as const;

export const PLATFORM_WORK_POWER_CONTRACT = {
  contract: "yomni.platform.work-power",
  apiVersion: 1,
} as const;

/** Legacy work-only modes accepted by get/set on the version 1 service. */
export const WORK_POWER_MODES = ["whenPluggedIn", "always", "never"] as const;
export type WorkPowerMode = (typeof WORK_POWER_MODES)[number];
export interface WorkPowerStatus {
  readonly mode: WorkPowerMode;
  readonly active: boolean;
}

export const WORK_POWER_POLICIES = ["on", "agent", "off"] as const;
export type WorkPowerPolicy = (typeof WORK_POWER_POLICIES)[number];

export interface WorkPowerPreferences {
  readonly policy: WorkPowerPolicy;
  readonly agentOnAcOnly: boolean;
}

/** Version 1 state/configure/stateChanged distinguish the policy from its live blocker. */
export interface WorkPowerState extends WorkPowerPreferences {
  readonly active: boolean;
}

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
  /** The primary application content has painted and background startup may proceed. */
  contentReady?(): void;
  onDelivery(listener: (message: PlatformWindowDelivery) => void): () => void;
  respondDelivery(id: string, result: unknown): Promise<void>;
  input(): Promise<unknown>;
  onInputChanged(listener: (input: unknown) => void): () => void;
  state(): Promise<PlatformWindowState>;
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  restore(): Promise<void>;
  close(): Promise<void>;
  /** Reveal and focus this window, restoring only if minimized and retaining its size/maximized state. */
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
export interface ApplicationPlatform {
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
  contract: "yomni.platform.application",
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
