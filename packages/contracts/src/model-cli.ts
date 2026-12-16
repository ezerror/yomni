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
/** canReplaceInput checks the scoped chat without receiving message content. */
export interface ModelCliReplacementCheck {
  readonly profileId: string;
  readonly retainedMessageIds: readonly string[];
}

export const AGENT_SESSION_HISTORY_CONTRACT = {
  contract: "yomni.agent.session-history",
  apiVersion: 1,
  transport: "clone",
} as const;
export const AGENT_SESSION_HISTORY_DRAG_TYPE = "application/x-yomni-agent-session-history";
export const AGENT_SESSION_HISTORY_PANEL = "yomni.model-cli.session-history-panel";
export const AGENT_SESSION_HISTORY_RESUME_COMMAND = "yomni.model-cli.session-history.resume";
export const AGENT_SESSION_HISTORY_OPEN_TOPIC = "yomni.model-cli.session-history.open-conversation";

export type AgentSessionHistoryPresentation =
  | { readonly mode: "chat" }
  | {
      readonly mode: "terminal";
      readonly ticket: string;
      readonly title: string;
      readonly historyKey?: string;
      readonly linked: boolean;
    };

export interface AgentSessionHistoryEntry {
  readonly key: string;
  readonly agent: string;
  readonly cwd?: string;
  readonly updatedAt: string;
  readonly createdAt?: string;
  readonly messageCount?: number;
  readonly project?: string;
  readonly worktree?: string;
  readonly currentWorktree?: boolean;
  readonly match?: string;
  readonly actions?: readonly AgentSessionHistoryAction[];
  readonly title?: string;
  readonly preview?: string;
  readonly previewRole?: AgentSessionHistoryMessage["role"];
  readonly model?: string;
  readonly branch?: string;
}

export interface AgentSessionHistoryMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface AgentSessionHistoryDetails {
  readonly entry: AgentSessionHistoryEntry;
  readonly firstPrompt?: string;
  readonly messages: readonly AgentSessionHistoryMessage[];
  readonly subagents: readonly AgentSessionHistoryEntry[];
  readonly actions: readonly AgentSessionHistoryAction[];
}

export type AgentSessionHistoryAction = "continue" | "jump-workspace" | "resume" | "copy-command" | "copy-id" | "copy-path" |
  "open-log" | "reveal-log" | "open-workspace" | "resume-chat" | "fork-terminal" | "handoff" | "delete";

export interface AgentSessionHistoryQuery {
  readonly scope?: "workspace" | "project" | "all";
  readonly text?: string;
  readonly agents?: readonly string[];
  readonly hideEmpty?: boolean;
  readonly sort?: "updated" | "created" | "relevance";
  readonly offset?: number;
}

export interface AgentSessionHistoryPage {
  readonly entries: readonly AgentSessionHistoryEntry[];
  readonly agents: readonly string[];
  readonly total: number;
  readonly refreshedAt?: string;
  readonly partial: boolean;
}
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
