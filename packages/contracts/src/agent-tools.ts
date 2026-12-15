import type { AgentToolExecutor } from "./agent-runtime";
import type { ToolCall } from "./session";
import type { ApprovalMode, ToolApprovalRequest, RememberedToolApproval } from "./mcp";
import type { ToolDefinition, ToolInputPreview } from "./plugins";
import type { ToolProviderContext } from "./tool-provider";
import type {
  ToolLoadingMode,
  ToolSettingsSnapshot,
  ToolCatalogEntry,
} from "./tool-settings";
export const TOOL_SEARCH_NAME = "yomni_tool_search";
export const TOOL_CALL_NAME = "yomni_tool_call";

export const AGENT_TOOLS_CATALOG_CONTRACT = {
  contract: "yomni.agent-tools.catalog",
  apiVersion: 1,
} as const;
export const AGENT_TOOLS_EXECUTION_CONTRACT = {
  contract: "yomni.agent-tools.execution",
  apiVersion: 1,
  transport: "reference",
} as const;
export const AGENT_TOOLS_MANAGEMENT_CONTRACT = {
  contract: "yomni.agent-tools.management",
  apiVersion: 1,
} as const;
export const AGENT_TOOLS_APPROVALS_CONTRACT = {
  contract: "yomni.agent-tools.approvals",
  apiVersion: 1,
} as const;
export interface AgentToolsExecutionOpen {
  readonly context: ToolProviderContext;
  /** Reopen only this verified pre-effect wait. This never authorizes the action. */
  readonly resumeToolWait?: import("./run-state").PersistedToolWait;
  /** Opaque preference/approval namespace chosen by the calling workflow. */
  readonly scopeKey?: string;
  readonly allowedToolIds?: readonly string[];
  /** Additional run restrictions; the manager intersects these with the real caller's policy. */
  readonly restrictions?: {
    readonly permissionBudget?: readonly string[];
    readonly readOnly?: boolean;
  };
  readonly lifetime: AbortSignal;
}
export interface AgentToolsExecutionSnapshot {
  readonly id: string;
  readonly definitions: readonly ToolDefinition[];
  readonly catalog: readonly ToolDefinition[];
  /** Provider identity comes from the manager's bound public catalog. */
  readonly owners: Readonly<Record<string, string>>;
}
export interface AgentToolsExecuteRequest {
  readonly id: string;
  readonly call: ToolCall;
  readonly maxResultBytes?: number;
  readonly maxResultTokens?: number;
}
export interface AgentToolsExecutionResult extends AgentToolsExecutionSnapshot {
  readonly content: string;
  readonly completed?: ReturnType<AgentToolExecutor["completedCall"]>;
}
export type AgentToolsExecutionEvent =
  | { readonly type: "progress"; readonly message: string }
  | { readonly type: "result"; readonly value: AgentToolsExecutionResult };
export interface AgentToolsPreviewRequest {
  readonly id: string;
  readonly call: {
    readonly id: string;
    readonly name: string;
    readonly delta: string;
    readonly reset?: boolean;
  };
}
export type AgentToolsPreview = ToolInputPreview | undefined;
export interface AgentToolsRememberedApproval extends RememberedToolApproval {
  readonly scopeKey: string;
}
export interface AgentToolViewInput {
  readonly sessionId: string;
  readonly callId: string;
  readonly phase: "approval" | "result";
  readonly locale: string;
}
/** Owner-derived tool presentation. Caller input never supplies call contents or results. */
export interface AgentToolView {
  readonly request: import("./plugin-ui").PluginUiRequest;
  readonly context: ToolProviderContext;
  readonly readOnly: boolean;
  /** Execution-time provider, derived from live ownership or saved provenance. */
  readonly provider?: string;
  readonly invokeError?: string;
}
export const AGENT_TOOL_PRESENTATION_SLOTS = (
  ["approval", "result"] as const
).map((phase) => ({
  id: `yomni.agent-tools.ui.tool.${phase}`,
  version: 1,
  kind: { id: "yomni.ui.tool.presentation", version: 1 },
  presentation: `tool.${phase}` as const,
}));

export interface AgentToolsPresentation {
  readonly provider?: string;
  readonly active?: ToolCall;
  readonly preview?: ToolCall;
  readonly completed?: { readonly call: ToolCall; readonly content: string };
}
export type ProjectAccess = "smart" | "review" | "edit" | "full";
export interface AgentToolsApprovalSnapshot {
  /** Omitted until the user chooses a policy for this project. */
  readonly projectAccess?: ProjectAccess;
  readonly mode: ApprovalMode;
  readonly pending: readonly (ToolApprovalRequest & {
    readonly scopeKey: string;
  })[];
  readonly remembered: readonly AgentToolsRememberedApproval[];
}
export interface AgentToolsSettings
  extends Omit<ToolSettingsSnapshot, "tools"> {
  readonly tools: readonly (ToolCatalogEntry & {
    readonly scopeEnabled: boolean;
    readonly scopeSource: "default" | "global" | "project" | "overlay";
    readonly scopeOverride: boolean | null;
  })[];
  readonly scopeKey: string;
  readonly issues: readonly {
    readonly owner: string;
    readonly message: string;
  }[];
}
export type AgentToolsPreferenceScope =
  import("./preference-scope").PreferenceScope;
export interface AgentToolsEnabledUpdate {
  readonly tools: readonly string[];
  readonly enabled: boolean | null;
  readonly scope?: AgentToolsPreferenceScope;
}
export interface AgentToolsLoadingUpdate {
  readonly scopeKey?: string;
  readonly tool: string;
  readonly mode: ToolLoadingMode | null;
}
