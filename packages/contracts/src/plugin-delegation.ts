import type { ModelSelection, PluginModelOption } from "./models";
import type { RunLimits } from "./agent-runtime";
import type { ToolContext } from "./plugins";
import type { SessionId, RunId } from "./session";

export type AgentIcon =
  | "bot"
  | "code"
  | "compass"
  | "book"
  | "sparkles"
  | "users";

/** Definitions are configuration, never an authority to grant tools or workspace access. */
export interface DelegateDefinition {
  readonly id: string;
  readonly name: string;
  readonly icon?: AgentIcon;
  readonly prompt: string;
  /** Foreground joins before the next model request; background joins before completion. */
  readonly mode?: "foreground" | "background";
  /** Omission selects the parent's currently available read-only tools. */
  readonly tools?: "inherit" | readonly string[];
  readonly selection?: ModelSelection;
  readonly limits?: RunLimits;
}
export interface DelegationSource {
  readonly mode?: "foreground" | "background";
  readonly owner: string;
  readonly parentSessionId: SessionId;
  readonly parentRunId: RunId;
  readonly parentToolCallId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly agentIcon?: AgentIcon;
}
/** Host-resolved immutable policy, persisted on a child or inside a primary execution binding. */
export interface DelegateExecution {
  /** Host-bound display metadata; absent on older task conversations. */
  readonly roleName?: string;
  readonly prompt: string;
  readonly toolIds: readonly string[];
  /** Host-only provenance for workflow additions; absent owner means permission-free interaction. */
  readonly workflowTools?: readonly {
    readonly id: string;
    readonly owner?: string;
  }[];
  readonly selection: ModelSelection;
  readonly limits: RunLimits;
}
export interface DelegationSnapshot {
  readonly id: SessionId;
  readonly agentId: string;
  readonly name: string;
  readonly runId?: RunId;
  readonly status:
    | "starting"
    | "running"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted";
  readonly error?: string;
}
export interface PluginDelegationApi {
  /** Effective team members captured when this conversation began. */
  roles?(context: ToolContext): Promise<readonly DelegateDefinition[]>;
  /** Settings metadata only; credentials and model endpoint details are excluded. */
  options?(projectId?: string): Promise<{
    tools: readonly { id: string; title: string }[];
    models: readonly PluginModelOption[];
  }>;
  spawn(
    context: ToolContext,
    definition: DelegateDefinition,
    task: string,
  ): Promise<DelegationSnapshot>;
  list(context: ToolContext): Promise<readonly DelegationSnapshot[]>;
  /** Wait for any selected child to settle. Reports arrive through the host input boundary. */
  wait(
    context: ToolContext,
    ids: readonly string[],
    timeoutMs?: number,
  ): Promise<readonly DelegationSnapshot[]>;
  stop(context: ToolContext, id: string): Promise<void>;
}
/** Metadata only for a host-inserted report; report text is untrusted child output. */
export interface DelegationBackgroundTask {
  readonly id: string;
  readonly status: import("./public-tasks").TaskStatus | "unknown";
}
export interface DelegationReportSource {
  readonly name: string;
  readonly status: DelegationSnapshot["status"];
  /** Bounded display text, excluding the model-facing envelope. */
  readonly report: string;
  readonly sessionId: SessionId;
  readonly runId?: RunId;
  readonly parentRunId: RunId;
  readonly backgroundTasks?: readonly DelegationBackgroundTask[];
  readonly taskUpdate?: true;
}
