import type {
  ModelProfile,
  ReasoningEffort,
  CliReasoningOption,
} from "./model-profiles";
export type { CliReasoningOption } from "./model-profiles";
export interface AgentConnectionInput {
  id?: string | undefined;
  name: string;
  adapterId: string;
  executable: string;
  launchArgs?: readonly string[] | undefined;
  authentication: "cli" | "isolated-cli";
  enabled: boolean;
  models: readonly string[];
  availableModels?: readonly string[] | undefined;
}
export interface AgentConnection extends AgentConnectionInput {
  readonly inspection?: ConnectionInspection;
  id: string;
  updatedAt: string;
}
export interface AgentModel {
  images?: boolean;
  id: string;
  name: string;
  reasoningEfforts: readonly ReasoningEffort[];
  supportsFastMode?: boolean;
  reasoningOptions?: readonly CliReasoningOption[];
}
export interface ConnectionInspection {
  status?: import("./model-account-status").ModelAccountStatus;
  resetOffer?: { token: string; retry: boolean };
  connected: boolean;
  account: {
    state: "connected" | "sign-in-required";
    label: string;
    managed: boolean;
  };
  models: readonly AgentModel[];
}
export interface ConnectionsApi {
  discover(input?: CliDiscoveryInput): Promise<readonly CliInstallation[]>;
  adapters(): Promise<readonly ConnectionAdapterDescriptor[]>;
  list(): Promise<readonly AgentConnection[]>;
  save(input: AgentConnectionInput): Promise<AgentConnection>;
  inspect(id: string): Promise<ConnectionInspection>;
  modelOptions(id: string, model: string): Promise<AgentModel>;
  login(id: string): Promise<void>;
  logout(id: string): Promise<void>;
  cancelLogin(id: string): Promise<void>;
  remove(id: string): Promise<void>;
}
export interface CliDiscoveryInput {
  adapterId?: string | undefined;
  executable?: string | undefined;
  version?: boolean | undefined;
}
export interface CliInstallation {
  adapterId: string;
  executable?: string;
  version?: string;
  error?: string;
}
export interface CliVersionStatus {
  state: "not-installed" | "unavailable" | "current" | "update-available";
  installedVersion?: string;
  latestVersion?: string;
  canUpgrade: boolean;
  releasesUrl: string;
}
export type CliResetOutcome =
  | "reset"
  | "nothing-to-reset"
  | "no-credit"
  | "refresh-required"
  | "retry";
export interface ConnectionAdapterDescriptor {
  id: string;
  name: string;
  executable: string;
  providerId: string;
  protocol: "codex-app-server" | "claude-json" | "acp";
  capabilities: {
    isolatedLogin: boolean;
    modelDiscovery: boolean;
    manualModels: boolean;
    resume: boolean;
    approvals: boolean;
    resetCredits?: boolean;
    versionMaintenance?: boolean;
  };
}
export type ConnectedModelProfile = ModelProfile & {
  connection: { kind: "agent"; adapterId: string; instanceId: string };
};
