import type { AgentEvent, ModelRequest } from "./agent-runtime";
import type { ModelSelection } from "./model-profiles";
export type {
  AgentConnection,
  AgentConnectionInput,
  AgentLaunchApprovalMode,
  AgentLaunchCatalog,
  AgentLaunchCatalogInput,
  AgentLaunchCatalogItem,
  AgentLaunchOverride,
  AgentLaunchPreferences,
  AgentLaunchResolution,
  AgentLaunchSurface,
  AgentModel,
  CliDiscoveryInput,
  CliInstallation,
  CliResetOutcome,
  CliVersionStatus,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
  CustomCliLaunchAgent,
  ManagedTerminalAgentLaunch,
  ResolveAgentLaunchInput,
  TerminalAgentLaunch,
} from "./connections";
export const MODEL_CLI_CATALOG_CONTRACT = {
  contract: "yomni.models.cli-catalog",
  apiVersion: 1,
} as const;
export const MODEL_CLI_TERMINAL_LAUNCH_CONTRACT = {
  contract: "yomni.models.cli-terminal-launch",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface ModelCliTerminalLaunchRequest {
  readonly ticket: string;
  readonly lifetime: AbortSignal;
}
export const MODEL_CLI_OPERATIONS_CONTRACT = {
  contract: "yomni.models.cli-operations",
  apiVersion: 1,
} as const;
export const MODEL_CLI_RUNTIME_CONTRACT = {
  contract: "yomni.models.cli-runtime",
  apiVersion: 1,
} as const;

export const MODEL_CONNECTION_TASKS_CONTRACT = {
  contract: "yomni.models.connection-tasks",
  apiVersion: 1,
} as const;
export interface ModelConnectionTaskInput
  extends Omit<import("./connection-tasks").ConnectionTaskInput, "references"> {
  /** The caller resolves authorized public resources before crossing this boundary. */
  readonly references?: readonly { readonly bytes: Uint8Array }[];
}
export interface ModelConnectionTaskRequest {
  readonly input: ModelConnectionTaskInput;
  readonly context: import("./tool-provider").ToolProviderContext;
}
export interface ModelTaskConnection {
  readonly id: string;
  readonly name: string;
  readonly models: readonly string[];
  readonly capabilities: readonly string[];
}
export type { ConnectionTaskResult } from "./connection-tasks";
/** Native CLI agents own their tools and thread bindings. This is distinct from model-only inference. */
export type ModelCliRequest = Omit<
  ModelRequest,
  "signal" | "recovery" | "reportToolProgress"
>;
export interface ModelCliRunInput {
  readonly profileId: string;
  readonly selection: ModelSelection;
  readonly executionMode?: import("./models").StartRunInput["executionMode"];
  readonly request: ModelCliRequest;
}
export type ModelCliEvent = AgentEvent;
