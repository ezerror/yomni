import type {
  ModelProfile,
  ReasoningEffort,
  CliReasoningOption,
  ModelSelection,
} from "./model-profiles";
import type { ApprovalMode } from "./mcp";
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
  /** Created from Agent Launch; follow its executable and discovered model catalog. */
  readonly launchManaged?: boolean;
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
export type CliLaunchIssue = "CLI_EXECUTABLE_MISSING" | "CLI_COMMAND_NOT_RUNNABLE";

export interface ConnectionInspection {
  /** Launch failed. Saved models may be shown but are not a live selection. */
  launchIssue?: CliLaunchIssue;
  status?: import("./model-account-status").ModelAccountStatus;
  resetOffer?: { token: string; retry: boolean };
  connected: boolean;
  account: {
    state: "connected" | "sign-in-required";
    label: string;
    managed: boolean;
    subscription?: boolean;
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
  launchCatalog(input?: AgentLaunchCatalogInput): Promise<AgentLaunchCatalog>;
  saveLaunchPreferences(
    input: AgentLaunchPreferences,
  ): Promise<AgentLaunchCatalog>;
  resolveLaunch(input: ResolveAgentLaunchInput): Promise<AgentLaunchResolution>;
}
export type AgentLaunchSurface = "chat" | "terminal";
export type AgentLaunchApprovalMode = "own" | ApprovalMode;
export interface AgentLaunchOverride {
  readonly surface?: AgentLaunchSurface | undefined;
  readonly enabled?: boolean | undefined;
  readonly executable?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly approvalMode?: AgentLaunchApprovalMode | undefined;
  readonly windowsSandbox?: "unelevated" | undefined;
}
export interface CustomCliLaunchAgent {
  readonly id: string;
  readonly name: string;
  readonly executable: string;
  readonly args: readonly string[];
}
export interface AgentLaunchPreferences {
  readonly revision?: number | undefined;
  readonly defaultSurface: AgentLaunchSurface;
  readonly defaultAgentId: string | null;
  readonly approvalMode: AgentLaunchApprovalMode;
  readonly overrides: Readonly<Record<string, AgentLaunchOverride>>;
  readonly customAgents: readonly CustomCliLaunchAgent[];
}
export interface AgentLaunchCatalogInput {
  readonly refresh?: boolean | undefined;
}
export interface AgentLaunchCatalogItem {
  readonly id: string;
  readonly name: string;
  readonly executable: string;
  readonly defaultExecutable: string;
  readonly args: readonly string[];
  /** Arguments generated for the native terminal launch, before any executable shim. */
  readonly terminalLaunchArgs?: readonly string[] | undefined;
  readonly windowsSandboxConfigurable?: boolean | undefined;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly surfaces: readonly AgentLaunchSurface[];
  readonly surface: AgentLaunchSurface;
  readonly approvalModes: readonly AgentLaunchApprovalMode[];
  readonly approvalModesBySurface: Readonly<
    Partial<Record<AgentLaunchSurface, readonly AgentLaunchApprovalMode[]>>
  >;
  readonly approvalMode: AgentLaunchApprovalMode;
  readonly chatReady: boolean;
  /** Runtime ID for using existing model connections in chat. */
  readonly chatHarnessId?: string | undefined;
  readonly terminalReady: boolean;
  /** Whether this agent can open Terminal with its own CLI defaults. */
  readonly terminalDefaultReady?: boolean | undefined;
  /** Native connections whose selected model can be applied in this terminal. */
  readonly terminalModelAdapterId?: string | undefined;
  /** A model selected for this harness can power a managed native terminal. */
  readonly terminalHarnessId?: string | undefined;
  /** This managed terminal can take over the native session of an existing chat. */
  readonly terminalHandoff?: boolean | undefined;
  readonly adapterId?: string | undefined;
  readonly installUrl?: string | undefined;
  readonly canInstall?: boolean | undefined;
  readonly custom?: boolean | undefined;
}
export interface AgentLaunchCatalog {
  readonly preferences: AgentLaunchPreferences;
  readonly agents: readonly AgentLaunchCatalogItem[];
  readonly effectiveDefaultAgentId: string | null;
}
export interface ResolveAgentLaunchInput {
  readonly agentId: string;
  readonly surface?: AgentLaunchSurface | undefined;
  /** Applied only to an explicit terminal launch using a supported model connection. */
  readonly selection?: ModelSelection | undefined;
  /** One explicit argv prompt for a new, standalone terminal. Supported agents only.
   * Visible in the process arguments. Omit for chat, managed models and resume. */
  readonly initialPrompt?: string | undefined;
  /** Bind the terminal launch to the conversation in the service call scope. */
  readonly continueConversation?: boolean | undefined;
}
export type AgentLaunchResolution = {
  readonly agentId: string;
  readonly name: string;
  readonly approvalMode?: ApprovalMode | undefined;
  readonly adapterId?: string | undefined;
} & (
  | {
      readonly surface: "chat";
      readonly selection?: ModelSelection | undefined;
      /** Present when this agent represents one connection, rather than an adapter. */
      readonly chatProfileId?: string | undefined;
    }
  | { readonly surface: "terminal"; readonly ticket: string }
);
/** Redeemed by an authorized terminal owner. The environment contains launch overrides only. */
export interface TerminalAgentLaunch {
  readonly name: string;
  readonly executable: string;
  readonly args: readonly string[];
  /** Original working directory from an authorized resume ticket. */
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | null>> | undefined;
  /** Encoding for Shift+Enter when the CLI expects CSI-u instead of Escape+Return. */
  readonly shiftEnter?: "csi-u";
  /** Reference launch only. Called once after the owning terminal starts the agent. */
  onStarted?(): Promise<void>;
}
/** Backend-only launch data, valid for the owning terminal's lifetime. */
export interface ManagedTerminalAgentLaunch extends TerminalAgentLaunch {
  readonly signal: AbortSignal;
  /** Ask a managed interactive agent to exit at its next safe boundary. */
  /** True permits closing the PTY. A busy provider rejects with MANAGED_TERMINAL_BUSY. */
  requestFinish?(options?: {
    interrupt?: boolean;
  }): void | true | Promise<void | true>;
  release(): Promise<void>;
}
export const MANAGED_TERMINAL_PROVIDER_CONTRACT = {
  contract: "yomni.models.managed-terminal-provider",
  apiVersion: 1,
  transport: "reference",
} as const;
export const MANAGED_TERMINAL_CONTROL_CONTRACT = {
  contract: "yomni.models.managed-terminal-control",
  apiVersion: 1,
} as const;
export const MANAGED_TERMINAL_BUSY = "managed-terminal-busy";
export type ManagedTerminalFinishResult =
  | { ok: true }
  | { ok: false; reason: "busy" };
export interface ManagedTerminalProviderRequest {
  readonly selection: ModelSelection;
  readonly lifetime: AbortSignal;
  readonly executable?: string | undefined;
  readonly continueConversation?: boolean | undefined;
}
export interface CliDiscoveryInput {
  adapterId?: string | undefined;
  executable?: string | undefined;
  version?: boolean | undefined;
}
export interface CliInstallation {
  launchIssue?: CliLaunchIssue;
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
