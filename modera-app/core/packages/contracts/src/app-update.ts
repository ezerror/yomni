export interface AppRelease {
  format: 1;
  repository: "modera-ai/modera-releases";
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
