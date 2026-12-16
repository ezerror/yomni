import type {
  Conversation,
  ConversationSummary,
  ConversationPatch,
  ChatMessage,
  ContextCheckpoint,
  RunLifecycle,
  RunInterruption,
  RunId,
  SessionId,
} from "./session";
import type { RunSnapshot } from "./models";
import type { ModelProfile, ModelSelection } from "./model-profiles";
import type { ConversationRecordHistoryBase } from "./conversation-records";
import type { ToolOutputPage } from "./tool-output";

export const CONVERSATION_WORKFLOW_OWNER = "yomni.conversation-workflow";
export const CONVERSATION_WORKFLOW_QUERY = {
  contract: "yomni.conversations.workflow.query",
  apiVersion: 1,
} as const;
export const CONVERSATION_WORKFLOW_WRITE = {
  contract: "yomni.conversations.workflow.write",
  apiVersion: 1,
} as const;
export const CONVERSATION_WORKFLOW_RUNS = {
  contract: "yomni.conversations.workflow.runs",
  apiVersion: 1,
} as const;
export const CONVERSATION_WORKFLOW_QUEUE = {
  contract: "yomni.conversations.workflow.queue",
  apiVersion: 1,
} as const;
/** Deletion receipts only; this service grants no conversation bodies or editing rights. */
export const CONVERSATION_WORKFLOW_CLEANUPS = {
  contract: "yomni.conversations.workflow.cleanups",
  apiVersion: 1,
} as const;
export interface ConversationCleanupOperations {
  pending(): Promise<readonly ConversationWorkflowDeleted[]>;
  acknowledge(sessionId: SessionId, owner: string): Promise<void>;
}
export interface ConversationCleanupChange {
  readonly sessionId: SessionId;
}
/** Optional content owner; refs and conversation metadata remain with the record owner. */
export const CONVERSATION_ATTACHMENT_CONTENT = {
  contract: "yomni.attachments.content",
  apiVersion: 1,
} as const;

export type ConversationWorkflowScheduledSource = Omit<
  NonNullable<Conversation["scheduledSource"]>,
  "projectId"
> & { readonly projectId?: string };
export type ConversationWorkflowSnapshot = Omit<
  Conversation,
  "projectId" | "scheduledSource"
> & {
  readonly projectId?: string;
  readonly scheduledSource?: ConversationWorkflowScheduledSource;
  readonly modelSelection?: ModelSelection;
  readonly recordRevision?: number;
  readonly titleOrigin?: "first-message" | "generated" | "agent" | "manual";
  readonly runRevision?: number;
  readonly inputHistory?: ConversationRecordHistoryBase;
  readonly inputClosed?: boolean;
  readonly recordBase?: ConversationRecordHistoryBase;
  readonly pendingMessageLinkReplacement?: {
    readonly ids: readonly string[];
    readonly fingerprint: string;
  };
};

export function runInterruption(
  run: Pick<RunLifecycle, "status" | "startMessageId"> | undefined,
): RunInterruption | undefined {
  if (run?.status !== "interrupted" && run?.status !== "cancelled")
    return undefined;
  return {
    status: run.status,
    ...(run.startMessageId ? { startMessageId: run.startMessageId } : {}),
  };
}

export function resumableRun(
  conversation: Pick<ConversationWorkflowSnapshot, "run" | "toolExecution" | "goal"> | null | undefined,
): RunLifecycle | undefined {
  if (!conversation || (conversation.goal && conversation.goal.status !== "complete"))
    return undefined;
  const { run, toolExecution } = conversation;
  if (run?.status === "interrupted" || run?.status === "cancelled" ||
      (run?.status === "failed" && toolExecution?.runId === run.runId))
    return run;
  return undefined;
}

export function launchedAgentApprovalMode(
  binding: ConversationWorkflowSnapshot["launchApproval"],
  profile: ModelProfile | undefined,
) {
  if (
    binding &&
    profile?.connection?.kind === "agent" &&
    profile.connection.adapterId === binding.adapterId &&
    (!binding.profileId || profile.id === binding.profileId)
  )
    return binding.mode;
}

/** Eligible only after a cancelled run confirms its exact initiating message. */
export function retractableCancelledInput(
  conversation: ConversationWorkflowSnapshot | null,
  runId: string,
): ChatMessage | undefined {
  const run = conversation?.run;
  if (!conversation || conversation.deletedAt || conversation.archived ||
      run?.status !== "cancelled" || run.runId !== runId ||
      !run.startMessageId || conversation.pendingInputs?.length ||
      conversation.toolExecution)
    return undefined;
  const index = conversation.messages.findIndex(({ id }) => id === run.startMessageId);
  const input = conversation.messages[index];
  if (input?.role !== "user" || input.delegationReport) return undefined;
  // Only observations whose entire range survives the recall may remain pending.
  if (conversation.pendingObservations?.length) {
    const kept = new Set(conversation.messages.slice(0, index).map(({ id }) => id));
    if (conversation.pendingObservations.some((item) =>
      item.runId === runId || !kept.has(item.startMessageId) || !kept.has(item.endMessageId),
    )) return undefined;
  }
  return conversation.messages.slice(index + 1).every((message) =>
    message.role === "assistant" && !message.content.trim() &&
    !message.toolCalls?.length && !message.toolCallId &&
    !message.attachments?.length && !message.uiAttachments?.length &&
    !message.images?.length && !message.changes?.length,
  ) ? input : undefined;
}
export type ConversationWorkflowSummary = Omit<
  ConversationSummary,
  "projectId"
> & { readonly projectId?: string };
export interface ConversationWorkspaceMetadata {
  readonly projectId?: string;
  readonly workspaceBinding?: NonNullable<Conversation["workspaceBinding"]>;
  readonly parentSessionId?: SessionId;
  readonly scheduledWorkspace?: NonNullable<Conversation["scheduledSource"]>["workspace"];
}

export function conversationWorkspaceMetadata(
  value: Pick<ConversationWorkflowSnapshot, "projectId" | "workspaceBinding" | "delegationSource" | "scheduledSource">,
): ConversationWorkspaceMetadata {
  return {
    ...(value.projectId ? { projectId: value.projectId } : {}),
    ...(value.workspaceBinding ? { workspaceBinding: value.workspaceBinding } : {}),
    ...(value.delegationSource ? { parentSessionId: value.delegationSource.parentSessionId } : {}),
    ...(value.scheduledSource?.workspace ? { scheduledWorkspace: value.scheduledSource.workspace } : {}),
  };
}

export type ConversationWorkflowRun = Omit<RunSnapshot, "projectId"> & {
  readonly projectId?: string;
};
export interface ConversationWorkflowChange {
  readonly sessionId: SessionId;
  readonly projectId?: string;
  readonly deleted?: boolean;
}
export interface ConversationWorkflowDeleted {
  readonly sessionId: SessionId;
  readonly projectId?: string;
  readonly owners: readonly string[];
  readonly forgetDerivedData: boolean;
}
export type UnstartedRunReconciliation =
  | "absent"
  | "reconciled"
  | "terminal"
  | "deleted"
  | "conflict";

export type ToolExecutionUpdate =
  | { readonly type: "prepared"; readonly assistant: ChatMessage }
  | { readonly type: "dispatched"; readonly callId: string }
  | { readonly type: "result"; readonly message: ChatMessage };

export interface ConversationMessageReplacement {
  readonly content: string;
  readonly attachmentIds: readonly string[];
  /** Check the selected native session before removing the current turn. */
  readonly cliProfileId?: string;
}

export interface ConversationReplacementBlock {
  readonly blocked: "linked" | "unavailable";
}

export interface ConversationWorkflowOperations {
  /** Seal this run's admission while retaining already queued input for a later turn. */
  closeInput(id: SessionId, runId: RunId): Promise<void>;
  catalog(): Promise<readonly ConversationWorkflowSummary[]>;
  claimQueuedInput(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
  ): Promise<ChatMessage>;
  markQueuedInputFailed(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    error: string,
  ): Promise<void>;
  clearQueuedInputs(
    id: SessionId,
    projectId: string | undefined,
    expectedIds: readonly string[],
    expectedContents?: readonly string[],
  ): Promise<void>;
  changeQueuedInput(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    change: import("@yomni/contracts/run-state").RunQueueChange,
  ): Promise<void>;
  previewMessageDeletion(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
  ): Promise<{
    messageIds: string[];
    attachmentIds: string[];
    revision: string;
    includesRecovery: boolean;
  }>;
  deleteMessageTurn(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    revision: string,
    replacement?: ConversationMessageReplacement,
  ): Promise<void | ConversationReplacementBlock>;
  retractCancelledInput(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
    messageId: string,
  ): Promise<boolean>;
  setBookmark(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    bookmarked: boolean,
  ): Promise<void>;
  fork(
    id: SessionId,
    projectId: string | undefined,
    throughMessageId: string,
    editContent?: string,
  ): Promise<ConversationWorkflowSnapshot>;
  openSideConversation(
    parentId: SessionId,
    projectId: string | undefined,
    input?: { readonly selectedText?: string; readonly temporary?: boolean },
  ): Promise<ConversationWorkflowSnapshot>;
  listSideConversations(
    parentId: SessionId,
    projectId: string | undefined,
  ): Promise<readonly ConversationWorkflowSummary[]>;
  list(
    projectId: string | undefined,
  ): Promise<readonly ConversationWorkflowSummary[]>;
  get(id: SessionId): Promise<ConversationWorkflowSnapshot | null>;
  getSummary(id: SessionId): Promise<ConversationWorkflowSummary | null>;
  getWorkspaceMetadata(id: SessionId): Promise<ConversationWorkspaceMetadata | null>;
  getForDisplay(id: SessionId): Promise<ConversationWorkflowSnapshot | null>;
  readToolOutput(
    id: SessionId,
    messageId: string,
    offset: number,
  ): Promise<ToolOutputPage | null>;
  workspaceSession(id: string, projectId: string | undefined): Promise<string>;
  scheduledWorkspace(
    id: string,
    projectId: string | undefined,
  ): Promise<import("@yomni/contracts").ScheduledTaskWorkspace | undefined>;
  setWorkspaceBinding(
    id: SessionId,
    projectId: string | undefined,
    binding?: NonNullable<ConversationWorkflowSnapshot["workspaceBinding"]>,
  ): Promise<ConversationWorkflowSnapshot>;
  workspaceUsers(
    projectId: string | undefined,
    resourceId: string,
  ): Promise<readonly ConversationWorkflowSummary[]>;
  workspaceUsersByPath(
    projectId: string | undefined,
    path: string,
  ): Promise<readonly ConversationWorkflowSummary[]>;
  stageSetup(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
  ): Promise<void>;
  updateSetupActivity(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    update: NonNullable<ChatMessage["setupActivity"]>,
    expectedRecordRevision: number,
  ): Promise<void>;
  listRuns(): Promise<readonly ConversationWorkflowRun[]>;
  interruptActiveRuns(): Promise<void>;
  beginRun(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
    run: RunLifecycle,
    queuedMessageId?: string,
    expectedWorkspaceResourceId?: string | null,
    executionBinding?: import("@yomni/contracts").ConversationExecutionBinding,
  ): Promise<ConversationWorkflowSnapshot>;
  /** Only replaces the automatic title belonging to this exact first message. */
  applyRunTitle(
    id: SessionId,
    firstMessageId: string,
    title: string,
    source: "agent" | "generated",
  ): Promise<boolean>;
  updateRun(
    id: SessionId,
    runId: RunId,
    patch: Partial<Omit<RunLifecycle, "version" | "runId" | "startedAt">>,
  ): Promise<void>;
  reconcileUnstartedRun(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
  ): Promise<UnstartedRunReconciliation>;
  updateRunDraft(
    id: SessionId,
    runId: RunId,
    draft: Pick<RunLifecycle, "content" | "thinking" | "metrics">,
  ): Promise<void>;
  finishRun(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
    status: "completed" | "cancelled" | "failed",
    message?: ChatMessage,
    error?: string,
    observation?: import("@yomni/contracts").PendingRunObservation,
    delegationReports?: readonly ChatMessage[],
  ): Promise<void>;
  pendingObservationIntents(): Promise<
    (import("@yomni/contracts").PendingRunObservation & {
      sessionId: SessionId;
      projectId?: string;
    })[]
  >;
  acknowledgeObservation(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
  ): Promise<void>;
  update(
    id: SessionId,
    patch: ConversationPatch,
  ): Promise<ConversationWorkflowSnapshot>;
  settleGoal(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
    complete: boolean,
    maxIterations?: number,
  ): Promise<ConversationWorkflowSnapshot["goal"]>;
  setScheduledSource(
    id: SessionId,
    source: NonNullable<ConversationWorkflowSnapshot["scheduledSource"]>,
  ): Promise<void>;
  setScheduledRoleExecution(
    id: SessionId,
    projectId: string | undefined,
    owner: string,
    authorizationProjectId: string | undefined,
    execution: NonNullable<ConversationWorkflowSnapshot["delegateExecution"]>,
  ): Promise<void>;
  delete(
    id: SessionId,
    cleanup?: {
      readonly owners: readonly string[];
      readonly forgetDerivedData: boolean;
    },
  ): Promise<void>;
  pendingPluginCleanups(): Promise<
    readonly import("@yomni/contracts/conversation-workflow").ConversationWorkflowDeleted[]
  >;
  acknowledgePluginCleanup(id: SessionId, owner: string): Promise<void>;
  create(
    projectId: string | undefined,
    options?: { hidden?: boolean; launchAgentId?: string },
  ): Promise<ConversationWorkflowSnapshot>;
  createDelegate(
    projectId: string | undefined,
    source: NonNullable<ConversationWorkflowSnapshot["delegationSource"]>,
    execution: NonNullable<ConversationWorkflowSnapshot["delegateExecution"]>,
  ): Promise<ConversationWorkflowSnapshot>;
  discardDrafts(projectId: string | undefined): Promise<void>;
  appendMessage(
    id: SessionId,
    message: ChatMessage,
    projectId?: string,
  ): Promise<ConversationWorkflowSnapshot>;
  appendUiMessage(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
  ): Promise<ConversationWorkflowSnapshot>;
  appendToolTurn(
    id: SessionId,
    messages: readonly ChatMessage[],
  ): Promise<void>;
  queueInput(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
  ): Promise<void>;
  saveToolExecution(
    id: SessionId,
    runId: RunId,
    update: ToolExecutionUpdate,
  ): Promise<void>;
  recoverToolExecution(
    id: SessionId,
    projectId: string | undefined,
  ): Promise<void>;
  readPendingInputs(
    id: SessionId,
    claim?: boolean,
    limit?: number,
    mode?: "all" | "steer",
  ): Promise<import("@yomni/contracts/run-state").RunQueueRead>;
  releaseQueuedInput(id: SessionId, messageId: string): Promise<void>;
  saveContextCheckpoint(
    id: SessionId,
    checkpoint: ContextCheckpoint,
  ): Promise<void>;
}

export const CONVERSATION_WORKFLOW_QUERY_METHODS = [
  "catalog",
  "previewMessageDeletion",
  "list",
  "listSideConversations",
  "get",
  "getSummary",
  "getWorkspaceMetadata",
  "getForDisplay",
  "readToolOutput",
  "workspaceSession",
  "scheduledWorkspace",
  "workspaceUsers",
  "workspaceUsersByPath",
  "listRuns",
  "pendingObservationIntents",
  "pendingPluginCleanups",
] as const;
export const CONVERSATION_WORKFLOW_WRITE_METHODS = [
  "deleteMessageTurn",
  "retractCancelledInput",
  "setBookmark",
  "fork",
  "openSideConversation",
  "setWorkspaceBinding",
  "stageSetup",
  "updateSetupActivity",
  "update",
  "setScheduledSource",
  "setScheduledRoleExecution",
  "delete",
  "acknowledgePluginCleanup",
  "create",
  "createDelegate",
  "discardDrafts",
  "appendMessage",
  "appendUiMessage",
] as const;

export const CONVERSATION_WORKFLOW_EXECUTION_METHODS = [
  "closeInput",
  "interruptActiveRuns",
  "beginRun",
  "applyRunTitle",
  "updateRun",
  "reconcileUnstartedRun",
  "updateRunDraft",
  "finishRun",
  "acknowledgeObservation",
  "settleGoal",
  "appendToolTurn",
  "saveToolExecution",
  "recoverToolExecution",
  "saveContextCheckpoint",
] as const;
export const CONVERSATION_WORKFLOW_QUEUE_METHODS = [
  "claimQueuedInput",
  "markQueuedInputFailed",
  "clearQueuedInputs",
  "changeQueuedInput",
  "queueInput",
  "readPendingInputs",
  "releaseQueuedInput",
] as const;
