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
  allowFastMode?: boolean | undefined;
  /** Optional model-only source; independent of native CLI execution. */
  subscription?:
    | {
        enabled: boolean;
        models: readonly string[];
        defaultHarness?: string;
        modelConfigurations?: Readonly<
          Record<string, import("./model-configuration").ModelConfiguration>
        >;
        modelBudgets?: Readonly<
          Record<string, import("./model-profiles").ModelRuntimeBudget>
        >;
      }
    | undefined;
  enabled: boolean;
  models: readonly string[];
  availableModels?: readonly string[] | undefined;
}
export interface AgentConnection extends AgentConnectionInput {
  /** Last inspection for settings, without starting the CLI. */
  inspection?: ConnectionInspection;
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
  checkedAt?: number;
  quota?: {
    observedAt: number;
    windows: readonly import("./model-profiles").ModelQuotaWindow[];
    balance?: string;
    resetCredits?: number;
    /** Separate provider-reported pools. Never merge model pools into account totals. */
    buckets?: readonly {
      id: string;
      label?: string;
      windows: readonly import("./model-profiles").ModelQuotaWindow[];
    }[];
  };
  connected: boolean;
  account: {
    state: "connected" | "sign-in-required";
    label: string;
    managed: boolean;
    subscription?: boolean;
    plan?: string;
    product?: string;
  };
  models: readonly AgentModel[];
}
export interface ConnectionsApi {
  discover(): Promise<readonly CliInstallation[]>;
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
export interface CliInstallation {
  adapterId: string;
  executable?: string;
  version?: string;
  error?: string;
}
export interface ConnectionAdapterDescriptor {
  id: string;
  name: string;
  executable: string;
  providerId: string;
  protocol: "codex-app-server" | "claude-json" | "acp";
  capabilities: {
    subscriptionInference?: boolean;
    isolatedLogin: boolean;
    modelDiscovery: boolean;
    manualModels: boolean;
    resume: boolean;
    approvals: boolean;
  };
}
export type ConnectedModelProfile = ModelProfile & {
  connection: { kind: "agent"; adapterId: string; instanceId: string };
};

/** Stable published model-only profile identity for a CLI-owned subscription. */
export function subscriptionModelProfileId(connectionId: string): string {
  return `subscription:${connectionId}`;
}
