import type { ModelSelection, PluginModelOption, StartedRun } from "./models";
import type { ToolContext } from "./plugins";
import type { DelegateDefinition } from "./plugin-delegation";
import type { ConversationExecutorRef } from "./conversation-executors";

export interface ScheduledRunOptions {
  /** Resolve a provider-owned executor through the ordinary conversation pipeline.
   * A prepared conversation retains its first committed executor policy on follow-ups. */
  readonly executor?: ConversationExecutorRef;
}

export interface ScheduledRunResult {
  readonly outcome:
    | "running"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted"
    | "unknown";
  /** Only the selected run's persisted terminal assistant text; never conversation history. */
  readonly text: string;
  readonly truncated?: boolean;
}

/** Selected historical/material data, never system messages or execution authority. */
export interface ScheduledContextInput {
  readonly version: 1;
  readonly revision: string;
  readonly sources: readonly {
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly kind: "conversation" | "reference" | "material";
  }[];
}

/** Host-generated audit of the selected input portion, not the whole model request. */
export interface ScheduledContextManifest {
  readonly version: 1;
  readonly revision: string;
  readonly hash: string;
  readonly sources: readonly {
    readonly id: string;
    readonly title: string;
    readonly kind: "conversation" | "reference" | "material";
    readonly hash: string;
  }[];
}

/** Resumable presentation snapshot; does not expose tool arguments or approval authority. */
export interface ScheduledRunSnapshot extends ScheduledRunResult {
  /** Metrics for this exact owner-bound run, when available. */
  readonly metrics?: Pick<
    import("./session").RunMetrics,
    "usage" | "usageSource" | "durationMs"
  >;
  readonly runId?: string;
  readonly eventSequence?: number;
  readonly waitingForInput?: boolean;
  readonly tools: readonly {
    readonly id: string;
    readonly name: string;
    readonly title: string;
  }[];
  readonly context?: ScheduledContextManifest;
}

/** Extra workflow tools do not modify the user's saved role definition. */
export const SCHEDULED_ROLE_START_REJECTED = "SCHEDULED_ROLE_START_REJECTED";
export interface ScheduledRoleOptions {
  /** Select the named direct report from this caller's committed team in the same project.
   * The provider resolves the frozen role and intersects its grants with the worker's current catalog. */
  readonly teamSessionId?: string;
  /** Start an unrestricted native worktree conversation through the ordinary agent pipeline.
   * Requires a native Git worktree source, inherited tools and no role limits. */
  readonly nativeExecution?: boolean;
  /** Resolved and checked through the same host input pipeline as native chat. */
  readonly attachmentIds?: readonly string[];
  /** Host validates permission-free interaction tools or tools owned by the caller.
   * Forbidden delegation, scheduling, plugin-management and injection permissions remain excluded. */
  readonly workflowTools: readonly string[];
  /** Frozen by the host and quoted as data in a fresh conversation's user input. */
  readonly context?: ScheduledContextInput;
  /** Graph-compiled native input; incompatible with a second scheduled context envelope. */
  readonly contextMode?: "compiled";
  readonly contextInput?: string;
}

/** Allocated by the host; plugins may request isolation but cannot supply a path. */
export interface ScheduledTaskWorkspace {
  readonly kind: "git-worktree";
  /** Canonical workspace directory and allocating worktree owner identities. */
  readonly resourceId?: string;
  readonly worktreeId?: string;
  readonly path: string;
  readonly baseCommit?: string;
  readonly baseBranch?: string;
  readonly checkout?: "branch" | "detached";
  /** Last host-observed branch; absent for a detached checkout. */
  readonly branch?: string;
  /** Released paths must not be used for execution. */
  readonly released?: true;
}
/** Display and optional navigation for any plugin-owned task conversation. */
export interface TaskSourcePresentation {
  readonly label: string;
  /** Localized title is displayed in place of label; navigation identity stays unchanged. */
  readonly locales?: import("./localization").MetadataLocales;
  readonly icon?: "clock" | "workflow";
  readonly panel?: {
    readonly id: string;
    readonly resource?: string;
  };
}
export interface ScheduledTaskSource {
  readonly taskId: string;
  readonly workbenchId: string;
  /** Recover this exact owner/task/workbench conversation on repeated allocation. */
  readonly reuseSession?: boolean;
  /** Optional display metadata for a plugin-owned task conversation. */
  readonly presentation?: TaskSourcePresentation;
  /** Ignored by the plugin API; bound to the calling plugin by the host. */
  readonly owner?: string;
  readonly workspace?: "git-worktree";
  /** Pinned commit in the project repository to start an isolated task workspace from. */
  readonly baseCommit?: string;
  readonly baseBranch?: string;
  readonly checkout?: "branch" | "detached";
  readonly includeLocalChanges?: boolean;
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
  options?(projectId: string): Promise<{
    isolatedWorkspaces?: boolean;
    projects?: readonly { id: string; name: string }[];
    conversations: readonly { id: string; title: string }[];
    models: readonly PluginModelOption[];
  }>;
  /** Allocate a task-owned conversation, or validate and reuse its previous conversation. */
  prepare?(
    target: ScheduledRunTarget,
    title: string,
    fresh: boolean,
    source?: ScheduledTaskSource,
  ): Promise<ScheduledRunTarget>;
  /** Read only the caller's host-bound task workspace; never accepts a plugin-supplied path. */
  workspace?(
    target: ScheduledRunTarget,
  ): Promise<ScheduledTaskWorkspace | undefined>;
  /** Release the caller's idle, clean task worktree while retaining its Git branch and commits. */
  archiveWorkspace?(target: ScheduledRunTarget): Promise<{ branch?: string }>;
  workspaceStatus?(target: ScheduledRunTarget): Promise<{
    head: string;
    branch?: string;
    changes: string;
    dirty: boolean;
  }>;
  createWorkspaceBranch?(
    target: ScheduledRunTarget,
    name: string,
  ): Promise<ScheduledTaskWorkspace>;
  /** Validate a model/space; an empty sessionId leaves conversation allocation until execution. */
  target?(
    projectId: string,
    sessionId: string,
    selection: ModelSelection,
    authorizationProjectId?: string,
  ): Promise<ScheduledRunTarget>;
  inspect(
    target: ScheduledRunTarget,
    runId?: string,
  ): Promise<{
    busy: boolean;
    /** Current exact run; a stale explicit runId never reveals its replacement. */
    runId?: string;
    /** Live native interaction wait, not a terminal outcome or a restartable stack. */
    waitingForInput?: boolean;
    modelIssue?: import("./model-errors").ModelConnectionError;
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
    options?: ScheduledRunOptions,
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
  /** Continue an exact failed role run in its owner-bound task conversation, retaining history and role policy. */
  continueRole?(
    target: ScheduledRunTarget,
    previousRunId: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<StartedRun>;
  /** Cancels only this owner's exact run in a prepared task-owned conversation. */
  stop?(target: ScheduledRunTarget, runId: string): Promise<void>;
  /** Unknown/replaced run IDs return unknown with empty text. */
  result?(
    target: ScheduledRunTarget,
    runId: string,
  ): Promise<ScheduledRunResult>;
  /** Read only this owner's exact run. Replaced IDs return unknown without content. */
  snapshot?(
    target: ScheduledRunTarget,
    runId: string,
  ): Promise<ScheduledRunSnapshot>;
}
export const SCHEDULED_CHAT_MESSAGES = {
  contract: "yomni.scheduled-chat-messages",
  apiVersion: 1,
} as const;
export const SCHEDULE_CHAT_MESSAGE_PERMISSION = "yomni.scheduler.messages.schedule";

/** The caller's service scope binds the original conversation or a new-chat draft. */
export interface ScheduleChatMessageInput {
  readonly id: string;
  readonly content: string;
  readonly at: string;
  readonly selection: import("./model-profiles").ModelSelection;
}
