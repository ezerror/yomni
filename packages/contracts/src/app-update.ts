export interface AppRelease {
  format: 1;
  repository: "ezerror/yomni" | "ezerror/yomni";
  channel: "stable";
  version: string;
  publishedAt: string;
  notes: { zhCN: string; en?: string | undefined };
  capabilities: Record<string, number>;
  bundledPlugins: { id: string; version: string }[];
  assets: {
    platform: "win32-x64";
    filename: string;
    url: string;
    sha256: string;
    bytes: number;
  }[];
}
export interface AppUpdateState {
  phase:
    | "idle"
    | "checking"
    | "current"
    | "available"
    | "downloading"
    | "verifying"
    | "ready"
    | "installing"
    | "error";
  currentVersion: string;
  /** Set when the updater successfully installed the running version. */
  installedUpdate?: boolean | undefined;
  automatic: boolean;
  canInstall: boolean;
  release?: AppRelease | undefined;
  received: number;
  total: number;
  progress: number;
  checkedAt?: string | undefined;
  error?: string | undefined;
  warnings: string[];
}
export interface AppUpdateApi {
  snapshot(): Promise<AppUpdateState>;
  check(): Promise<AppUpdateState>;
  download(): Promise<void>;
  cancel(): Promise<void>;
  install(): Promise<void>;
  onChanged(listener: (state: AppUpdateState) => void): () => void;
}

export const APP_UPDATE_QUERY_CONTRACT = {
  contract: "yomni.updates.query",
  apiVersion: 1,
} as const;
export const APP_UPDATE_OPERATIONS_CONTRACT = {
  contract: "yomni.updates.operations",
  apiVersion: 1,
} as const;
