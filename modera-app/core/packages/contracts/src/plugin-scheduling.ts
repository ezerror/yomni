import type { ModelSelection, StartedRun } from "./models";
import type { ToolContext } from "./plugins";
import type { DelegateDefinition } from "./plugin-delegation";

export interface ScheduledRunResult {
  readonly outcome: "running" | "completed" | "cancelled" | "failed" | "interrupted" | "unknown";
  /** Only the selected run's persisted terminal assistant text; never conversation history. */
  readonly text: string;
  readonly truncated?: boolean;
}

/** Extra workflow tools do not modify the user's saved role definition. */
export interface ScheduledRoleOptions {
  /** Host validates permission-free interaction tools or tools owned by the caller.
   * Forbidden delegation, scheduling, plugin-management and injection permissions remain excluded. */
  readonly workflowTools: readonly string[];
}

/** Allocated by the host; plugins may request isolation but cannot supply a path. */
export interface ScheduledTaskWorkspace {
  readonly kind: "git-worktree";
  readonly path: string;
}
export interface ScheduledTaskSource {
  readonly taskId: string;
  readonly workbenchId: string;
  /** Ignored by the plugin API; bound to the calling plugin by the host. */
  readonly owner?: string;
  readonly workspace?: "git-worktree";
  /** Native chat and composer for task roles. An idle legacy source may be upgraded
   * with prepare(fresh=false); once native, it cannot be downgraded. */
  readonly conversationMode?: "native";
}

/** Persistable target captured from a live host-bound tool call. */
export interface ScheduledRunTarget {
  readonly projectId: string;
  readonly sessionId: string;
  readonly selection: ModelSelection;
  /** Independent execution may be authorized by the project where the user created the task.
   * Never grants access to that project's directory or to a different project's scope. */
  readonly authorizationProjectId?: string;
}
export interface PluginSchedulingApi {
  /** Bounded metadata for a user-created schedule; never includes message bodies or credentials. */
  options?(projectId: string): Promise<{ isolatedWorkspaces?: boolean; projects?: readonly { id: string; name: string }[]; conversations: readonly { id: string; title: string }[]; models: readonly { profileId: string; name: string; models: readonly string[]; efforts?: Readonly<Record<string, readonly ModelSelection["reasoningEffort"][]>> }[] }>;
  /** Allocate a task-owned conversation, or validate and reuse its previous conversation. */
  prepare?(target: ScheduledRunTarget, title: string, fresh: boolean, source?: ScheduledTaskSource): Promise<ScheduledRunTarget>;
  /** Validate a model/space; an empty sessionId leaves conversation allocation until execution. */
  target?(projectId: string, sessionId: string, selection: ModelSelection, authorizationProjectId?: string): Promise<ScheduledRunTarget>;
  inspect(
    target: ScheduledRunTarget,
    runId?: string,
  ): Promise<{
    busy: boolean;
    /** Current exact run; a stale explicit runId never reveals its replacement. */
    runId?: string;
    /** Live native interaction wait, not a terminal outcome or a restartable stack. */
    waitingForInput?: boolean;
    outcome:
      | "running"
      | "completed"
      | "cancelled"
      | "failed"
      | "interrupted"
      | "unknown";
  }>;
  capture(context: ToolContext): Promise<ScheduledRunTarget>;
  /** Starts through the regular run/approval pipeline; fails if disabled or busy. */
  start(
    target: ScheduledRunTarget,
    prompt: string,
    signal: AbortSignal,
  ): Promise<StartedRun>;
  /** One role attempt in a fresh, prepared task-owned conversation. No live parent is required.
   * Role selection overrides target selection; omitted tools select available read-only tools.
   * The host snapshots the role and workflow tools before awaiting and retains their resolved
   * policy on the conversation. Ordinary user follow-ups retain that policy with a new run ID. */
  startRole?(
    target: ScheduledRunTarget,
    role: DelegateDefinition,
    prompt: string,
    signal: AbortSignal,
    options?: ScheduledRoleOptions,
  ): Promise<StartedRun>;
  /** Cancels only this owner's exact run in a prepared task-owned conversation. */
  stop?(target: ScheduledRunTarget, runId: string): Promise<void>;
  /** Unknown/replaced run IDs return unknown with empty text. */
  result?(target: ScheduledRunTarget, runId: string): Promise<ScheduledRunResult>;
}
