import type { ChatMessage, RunId, SessionId } from "./session";
import type { StartRunInput, StartedRun, RunEvent } from "./models";
import type { ModelSelection } from "./model-profiles";
import type { ToolContext, CompletedRunObservation } from "./plugins";
import type {
  ConversationWorkflowRun,
  ConversationWorkflowSnapshot,
} from "./conversation-workflow";
import type {
  PluginDelegationApi,
  DelegateDefinition,
  DelegationSnapshot,
} from "./plugin-delegation";
import type {
  ScheduledRunTarget,
  ScheduledRunOptions,
  ScheduledRoleOptions,
  ScheduledRunResult,
  ScheduledRunSnapshot,
  ScheduledTaskWorkspace,
} from "./plugin-scheduling";

export const RUN_EXECUTION_OWNER = "yomni.runs";
export const RUN_EXECUTION_QUERY = {
  contract: "yomni.runs.query",
  apiVersion: 1,
} as const;
export const RUN_EXECUTION_COMMANDS = {
  contract: "yomni.runs.commands",
  apiVersion: 1,
} as const;
export const RUN_EXECUTION_CONTROL = {
  contract: "yomni.runs.control",
  apiVersion: 1,
} as const;
export const RUN_EXECUTION_MANAGEMENT = {
  contract: "yomni.runs.management",
  apiVersion: 1,
} as const;
export const RUN_EXECUTION_SCHEDULING = {
  contract: "yomni.runs.scheduling",
  apiVersion: 1,
} as const;
export const RUN_EXECUTION_DELEGATION = {
  contract: "yomni.runs.delegation",
  apiVersion: 1,
} as const;
export const RUN_EXECUTION_OBSERVATIONS = {
  contract: "yomni.runs.observations",
  apiVersion: 1,
} as const;
export const RUN_OBSERVATION_GENERATION = {
  contract: "yomni.runs.observation-generation",
  apiVersion: 1,
} as const;

/** Domain relations are optional. Navigation tokens are not persisted or interpreted by this owner. */
export type RunExecutionInput = Omit<StartRunInput, "projectId"> & {
  /** Per-send UUID. A repeat from the same caller can only recover the original
   * receipt for identical input. It never authorizes a second dispatch. */
  readonly submissionId?: string;
  readonly projectId?: string | undefined;
  readonly workspaceResource?: string;
  readonly toolRestrictions?: {
    readonly permissionBudget?: readonly string[];
    readonly readOnly?: boolean;
  };
};
export type RunExecutionTarget = Omit<ScheduledRunTarget, "projectId"> & {
  readonly projectId?: string | undefined;
  readonly workspaceResource?: string;
};
export type RunExecutionContext = Omit<
  ToolContext,
  "signal" | "reportProgress" | "toolVersions"
>;
export type RunExecutionObservation = Omit<
  CompletedRunObservation,
  "projectId"
> & { readonly projectId?: string | undefined };
export interface RunQueueInput {
  /** Stable UUID for a replayed transport delivery. Omit for an ordinary composer submission. */
  readonly messageId?: string;
  readonly runId: RunId;
  readonly sessionId: SessionId;
  readonly projectId?: string | undefined;
  readonly content: string;
  readonly attachmentIds?: readonly string[];
  readonly timing?: "after-turn" | "steer";
  readonly selection?: ModelSelection;
}
export interface RunObservationGenerationInput {
  readonly token: string;
  readonly instructions: string;
}
export interface RunObservationGenerationResult {
  readonly text: string;
  readonly usage?: import("./session").TokenUsage;
}
/** Task coordination only; message bodies remain behind the conversation query service. */
export interface RunScheduledTerminal {
  readonly runId: RunId;
  readonly status: "completed" | "cancelled" | "failed";
  readonly modelIssue?: import("./model-errors").ModelConnectionError;
}

export interface RunExecutionOperations {
  schedulingOptions(
    projectId?: string,
    workspaceResource?: string,
  ): Promise<RunSchedulingOptions>;
  scheduledTarget(
    projectId: string | undefined,
    sessionId: string,
    selection: ModelSelection,
    authorizationProjectId?: string,
    workspaceResource?: string,
  ): Promise<RunExecutionTarget>;
  prepareScheduled(
    target: RunExecutionTarget,
    title: string,
    fresh: boolean,
    source?: import("./plugin-scheduling").ScheduledTaskSource,
  ): Promise<RunExecutionTarget>;
  archiveScheduledWorkspace(
    target: RunExecutionTarget,
  ): Promise<{ readonly branch?: string }>;
  scheduledWorkspaceStatus(
    target: RunExecutionTarget,
  ): Promise<import("./worktrees").WorktreeStatus>;
  createScheduledWorkspaceBranch(
    target: RunExecutionTarget,
    name: string,
  ): Promise<ScheduledTaskWorkspace>;
  list(): Promise<readonly ConversationWorkflowRun[]>;
  isSessionBusy(sessionId: string): Promise<boolean>;
  hasUnsettledWork(): Promise<boolean>;
  start(input: RunExecutionInput): Promise<StartedRun>;
  enqueue(input: RunQueueInput): Promise<void>;
  steerQueued(
    input: Pick<RunQueueInput, "runId" | "sessionId" | "projectId"> & {
      messageId: string;
    },
  ): Promise<void>;
  retryQueued(
    input: Omit<RunExecutionInput, "content" | "attachmentIds">,
  ): Promise<StartedRun>;
  interruptWithQueued(
    input: Omit<RunExecutionInput, "content" | "attachmentIds"> & {
      messageId: string;
    },
  ): Promise<StartedRun>;
  deleteMessageTurn(
    sessionId: SessionId,
    projectId: string | undefined,
    messageId: string,
    revision: string,
  ): Promise<void>;
  deleteSession(
    sessionId: SessionId,
    forgetDerivedData?: boolean,
  ): Promise<void>;
  cancel(runId: RunId): Promise<boolean>;
  cancelSession(sessionId: SessionId): Promise<void>;
  cancelAll(): Promise<void>;
  continueWithoutWorkspacePreparation(runId: RunId): Promise<boolean>;
  suspendForUpdate(): Promise<string>;
  resumeAfterUpdate(token: string): Promise<void>;
  bindScheduledSource(
    sessionId: SessionId,
    source: NonNullable<ConversationWorkflowSnapshot["scheduledSource"]>,
  ): Promise<void>;
  inspectScheduledTarget(
    target: RunExecutionTarget,
    runId?: string,
  ): ReturnType<import("./plugin-scheduling").PluginSchedulingApi["inspect"]>;
  stopScheduledRun(target: RunExecutionTarget, runId: string): Promise<void>;
  scheduledRunResult(
    target: RunExecutionTarget,
    runId: string,
  ): Promise<ScheduledRunResult>;
  scheduledRunSnapshot(
    target: RunExecutionTarget,
    runId: string,
  ): Promise<ScheduledRunSnapshot>;
  scheduledTaskWorkspace(
    target: RunExecutionTarget,
  ): Promise<ScheduledTaskWorkspace | undefined>;
  startScheduledRun(
    target: RunExecutionTarget,
    prompt: string,
    options?: ScheduledRunOptions,
  ): Promise<StartedRun>;
  startScheduledRole(
    target: RunExecutionTarget,
    role: DelegateDefinition,
    prompt: string,
    options?: ScheduledRoleOptions,
  ): Promise<StartedRun>;
  continueScheduledRole(
    target: RunExecutionTarget,
    previousRunId: string,
    prompt: string,
  ): Promise<StartedRun>;
  captureScheduledTarget(
    context: RunExecutionContext,
  ): Promise<RunExecutionTarget>;
  requestObservation(
    context: RunExecutionContext,
    selection: ModelSelection,
  ): Promise<void>;
}
export interface RunSchedulingOptions {
  readonly isolatedWorkspaces: boolean;
  readonly conversations: readonly {
    readonly id: string;
    readonly title: string;
  }[];
  readonly models: readonly import("./models").PluginModelOption[];
}
export interface RunSchedulingOperations {
  options: RunExecutionOperations["schedulingOptions"];
  target: RunExecutionOperations["scheduledTarget"];
  prepare: RunExecutionOperations["prepareScheduled"];
  workspace: RunExecutionOperations["scheduledTaskWorkspace"];
  archiveWorkspace: RunExecutionOperations["archiveScheduledWorkspace"];
  workspaceStatus: RunExecutionOperations["scheduledWorkspaceStatus"];
  createWorkspaceBranch: RunExecutionOperations["createScheduledWorkspaceBranch"];
  inspect: RunExecutionOperations["inspectScheduledTarget"];
  capture: RunExecutionOperations["captureScheduledTarget"];
  start(
    target: RunExecutionTarget,
    prompt: string,
    signal: AbortSignal,
    options?: ScheduledRunOptions,
  ): Promise<StartedRun>;
  startRole(
    target: RunExecutionTarget,
    role: DelegateDefinition,
    prompt: string,
    signal: AbortSignal,
    options?: ScheduledRoleOptions,
  ): Promise<StartedRun>;
  continueRole(
    target: RunExecutionTarget,
    previousRunId: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<StartedRun>;
  stop: RunExecutionOperations["stopScheduledRun"];
  result: RunExecutionOperations["scheduledRunResult"];
  snapshot: RunExecutionOperations["scheduledRunSnapshot"];
}
export type RunDelegationOptions = Awaited<
  ReturnType<NonNullable<PluginDelegationApi["options"]>>
>;
export interface RunDelegationOperations {
  options(projectId?: string): Promise<RunDelegationOptions>;
  roles(context: RunExecutionContext): Promise<readonly DelegateDefinition[]>;
  spawn(
    context: RunExecutionContext,
    definition: DelegateDefinition,
    task: string,
  ): Promise<DelegationSnapshot>;
  list(context: RunExecutionContext): Promise<readonly DelegationSnapshot[]>;
  wait(
    context: RunExecutionContext,
    ids: readonly string[],
    timeoutMs?: number,
  ): Promise<readonly DelegationSnapshot[]>;
  stop(context: RunExecutionContext, id: string): Promise<void>;
}

export const RUN_QUERY_METHODS = [
  "list",
  "isSessionBusy",
  "hasUnsettledWork",
] as const;
export const RUN_COMMAND_METHODS = [
  "start",
  "retryQueued",
  "interruptWithQueued",
] as const;
export const RUN_CONTROL_METHODS = [
  "enqueue",
  "steerQueued",
  "cancel",
  "cancelSession",
  "continueWithoutWorkspacePreparation",
] as const;
export const RUN_MANAGEMENT_METHODS = [
  "deleteMessageTurn",
  "deleteSession",
  "cancelAll",
  "suspendForUpdate",
  "resumeAfterUpdate",
] as const;
export const RUN_SCHEDULING_METHODS = [
  "schedulingOptions",
  "scheduledTarget",
  "prepareScheduled",
  "archiveScheduledWorkspace",
  "scheduledWorkspaceStatus",
  "createScheduledWorkspaceBranch",
  "bindScheduledSource",
  "inspectScheduledTarget",
  "stopScheduledRun",
  "scheduledRunResult",
  "scheduledRunSnapshot",
  "scheduledTaskWorkspace",
  "startScheduledRun",
  "startScheduledRole",
  "continueScheduledRole",
  "captureScheduledTarget",
] as const;
export const RUN_DELEGATION_METHODS = [
  "options",
  "roles",
  "spawn",
  "list",
  "wait",
  "stop",
] as const;
export const RUN_OBSERVATION_METHODS = ["requestObservation"] as const;
export type { RunEvent, ChatMessage };
