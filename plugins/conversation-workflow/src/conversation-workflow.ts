import type {
  ConversationMessageReplacement,
  ConversationReplacementBlock,
  ConversationWorkflowSnapshot as Conversation,
  ConversationWorkflowSummary as ConversationSummary,
  ConversationWorkflowRun as RunSnapshot,
  ConversationWorkflowChange as ConversationCatalogEvent,
  UnstartedRunReconciliation,
  ConversationWorkflowOperations,
} from "@yomni/contracts/conversation-workflow";
import { conversationWorkspaceMetadata, retractableCancelledInput } from "@yomni/contracts/conversation-workflow";
import type {
  ConversationRecordQuery,
  ConversationRecordSnapshot,
} from "@yomni/contracts/conversation-records";
import type { ConversationRecordsClient } from "@yomni/plugin-sdk/conversation-records";
import {
  runCommitCoordinator,
  type RunStateClient,
} from "@yomni/plugin-sdk/run-state";
import {
  recordHistoryBase,
  matchesRecordHistory,
} from "@yomni/plugin-sdk/conversation-records";
import {
  composeConversation,
  composeRecordHeader,
  latestConversationAgent,
  recordFields,
  runData,
  recordMessages,
  recordSideConversation,
} from "./record-mapping";
import type { WorkflowAttachments } from "./attachments";
import {
  WorkflowAttachmentLifetime,
  messageAttachmentIds,
} from "./attachment-lifetime";
import { matchesToolWait, type RunQueuedStart, type RunSessionData } from "@yomni/contracts/run-state";
import type { HistoryDeletionIntent, WorkflowCleanupStore } from "./cleanup-store";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { editedMessageContent } from "@yomni/plugin-sdk/conversation-content";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import {
  deletionHistory,
  messageHistoryRevision,
  planMessageDeletion,
} from "./message-deletion";
import {
  archiveInterruptedOutput,
  preserveRunInterruption,
  canArchiveInterruptedOutput,
  restoreInterruptedDraft,
} from "./interrupted-output";
import { HostError } from "./workflow-error";
import { restoreQueuedStart } from "./queued-start";


import { SessionDraftStore } from "./session-draft-store";
import { isTaskSourcePresentation } from "./task-source-presentation";
import {
  commitToolExecution,
  recoverToolExecution,
  updateToolExecution,
  type ToolExecutionUpdate,
} from "./tool-execution-checkpoint";
import type {
  ChatMessage,
  ContextCheckpoint,
  ConversationPatch,
  RunLifecycle,
  RunLifecycleStatus,
  SessionId,
  RunId,
  ToolOutputPage,
} from "@yomni/contracts";
import { sliceToolOutputPage, toolOutputPreview } from "@yomni/contracts";

export interface ConversationWorkflowPorts {
  readonly records: ConversationRecordsClient;
  readonly runs: RunStateClient;
  readonly attachments?: WorkflowAttachments;
  readonly cleanup: WorkflowCleanupStore;
  readonly canReplaceInput?: (
    sessionId: SessionId,
    projectId: string | undefined,
    input: import("@yomni/contracts/model-cli").ModelCliReplacementCheck,
  ) => Promise<boolean>;
  readonly resolveLaunchApproval?: (
    agentId: string,
    projectId: string | undefined,
  ) => Promise<Conversation["launchApproval"]>;
  /** Metadata-only cleanup directory, including temporarily disabled providers. */
  readonly cleanupOwners?: () => readonly string[];
}

function firstMessageTitle(current: Conversation, message: ChatMessage) {
  if (
    current.titleOrigin === "manual" || current.delegationSource || current.delegateExecution ||
    current.scheduledSource || current.branchedFrom ||
    (current.title && current.title !== "新对话") ||
    (current.messages.length && !current.sideConversation)
  ) return {};
  const title = displayMessageContent(message).trim().slice(0, 32);
  if (current.sideConversation) return current.title ? {} : { title };
  if (message.role !== "user") return {};
  return { title: title || current.title, titleOrigin: "first-message" as const };
}

function messageLinkFingerprint(content: string, attachments: readonly string[]) {
  return createHash("sha256")
    .update(JSON.stringify([content.trim(), [...attachments].sort()]))
    .digest("hex");
}

function linkReplacement(
  message: ChatMessage,
  pending: Conversation["pendingMessageLinkReplacement"],
): ChatMessage {
  if (!pending || message.role !== "user" || message.delegationReport) return message;
  return pending.fingerprint === messageLinkFingerprint(
    message.content,
    message.attachments?.map(({ id }) => id) ?? [],
  ) ? { ...message, previousLinkIds: pending.ids } : message;
}

const unstartedRunError = "任务启动状态未完整保存；模型尚未执行。";

type RecordHistoryWrite = "unchanged" | { readonly append: readonly ChatMessage[] };

export class ConversationWorkflow implements ConversationWorkflowOperations {
  private readonly cleanupListeners = new Set<
    (
      change: import("@yomni/contracts/conversation-workflow").ConversationCleanupChange,
    ) => void
  >();
  onCleanupChanged(
    listener: (
      change: import("@yomni/contracts/conversation-workflow").ConversationCleanupChange,
    ) => void,
  ): () => void {
    this.cleanupListeners.add(listener);
    return () => this.cleanupListeners.delete(listener);
  }
  private cleanupChanged(sessionId: SessionId): void {
    for (const listener of this.cleanupListeners) {
      try {
        listener({ sessionId });
      } catch (error) {
        console.warn("Cleanup receipt observer failed", error);
      }
    }
  }
  private readonly queueClaims = new Map<SessionId, Map<string, string>>();
  private rememberClaim(
    id: SessionId,
    claimId: string,
    messages: readonly ChatMessage[],
  ): void {
    const claims = this.queueClaims.get(id) ?? new Map<string, string>();
    for (const message of messages) claims.set(message.id, claimId);
    this.queueClaims.set(id, claims);
  }

  private readonly changedListeners = new Set<
    (change: ConversationCatalogEvent) => void
  >();

  /** Durable changes from any caller, including runs and background work. */
  onChanged(listener: (change: ConversationCatalogEvent) => void): () => void {
    this.changedListeners.add(listener);
    return () => this.changedListeners.delete(listener);
  }
  /** Catalog invalidation from another writer of the independently owned data. */
  notifyChange(change: ConversationCatalogEvent): void {
    for (const listener of this.changedListeners) {
      try {
        listener(change);
      } catch (error) {
        console.warn("Conversation observer failed", error);
      }
    }
  }

  private readonly createdListeners = new Set<
    (conversation: Conversation) => void
  >();

  /** Observe a conversation after its first durable save. */
  onCreated(listener: (conversation: Conversation) => void): () => void {
    this.createdListeners.add(listener);
    return () => this.createdListeners.delete(listener);
  }

  private emitCreated(conversation: Conversation): void {
    for (const listener of this.createdListeners) {
      try {
        listener(conversation);
      } catch (error) {
        console.warn("Conversation creation observer failed", error);
      }
    }
  }

  claimQueuedInput(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
  ): Promise<ChatMessage> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      const claim = await this.ports.runs.claim(id, [messageId]);
      this.rememberClaim(id, claim.claimId, claim.messages);
      return claim.messages[0]!;
    });
  }

  markQueuedInputFailed(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    error: string,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      if (!current.pendingInputs?.some((item) => item.id === messageId)) return;
      await this.writeRun({
        ...current,
        pendingInputs: current.pendingInputs.map((item) =>
          item.id === messageId
            ? {
                ...item,
                queueFailure: {
                  ...item.queueFailure,
                  message: error.slice(0, 2000),
                  failedAt: new Date().toISOString(),
                },
              }
            : item,
        ),
      });
    });
  }

  clearQueuedInputs(
    id: SessionId,
    projectId: string | undefined,
    expectedIds: readonly string[],
    expectedContents?: readonly string[],
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new HostError(
          "NOT_FOUND",
          "session-queue",
          "Conversation unavailable",
          false,
        );
      await this.attachments.change(
        id,
        messageAttachmentIds(current.pendingInputs ?? []),
        [],
        () =>
          this.queueMutation(() =>
            this.ports.runs.queue.clear(id, expectedIds, expectedContents),
          ),
      );
    });
  }

  changeQueuedInput(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    change: import("@yomni/contracts/run-state").RunQueueChange,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new HostError(
          "NOT_FOUND",
          "session-queue",
          "Conversation unavailable",
          false,
        );
      const input = current.pendingInputs?.find(
        (item) => item.id === messageId,
      );
      if (!input)
        throw new HostError(
          "NOT_FOUND",
          "session-queue",
          "Queued input already consumed",
          false,
        );
      if (
        change.content !== undefined &&
        !change.content.trim() &&
        !input.attachments?.length
      )
        throw new HostError(
          "INVALID_STATE",
          "session-queue",
          "Queued content must contain text or an attachment",
          false,
        );
      await this.attachments.change(
        id,
        messageAttachmentIds(current.pendingInputs ?? []),
        messageAttachmentIds(
          (current.pendingInputs ?? []).filter(
            (item) => !change.remove || item.id !== messageId,
          ),
        ),
        () =>
          this.queueMutation(() =>
            this.ports.runs.queue.change(id, messageId, change),
          ),
      );
    });
  }
  private readonly drafts = new SessionDraftStore();
  private readonly queues = new Map<SessionId, Promise<void>>();

  private readonly attachments: WorkflowAttachmentLifetime;
  constructor(private readonly ports: ConversationWorkflowPorts) {
    this.attachments = new WorkflowAttachmentLifetime(
      ports.records,
      ports.runs,
      ports.cleanup,
      ports.attachments,
    );
  }
  retryAttachmentCleanup(): Promise<void> {
    return this.attachments.collect();
  }
  async recordAttachmentsChanged(
    id: string,
    released: readonly string[],
  ): Promise<void> {
    if (!released.length) return;
    await this.ports.cleanup.stageAttachments(id, released);
    await this.attachments.collect();
  }
  private async queueMutation<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? error.code
          : undefined;
      if (code === "CONFLICT")
        throw new HostError(
          "CONFLICT",
          "session-queue",
          error instanceof Error
            ? error.message.startsWith("Stop processing")
              ? "Queued input is being processed or still running; stop it before clearing"
              : error.message
            : "Queue changed; reload it before retrying",
          true,
          error,
        );
      if (code === "NOT_FOUND" || code === "DELETED")
        throw new HostError(
          "NOT_FOUND",
          "session-queue",
          "Queued input is no longer available",
          false,
          error,
        );
      throw error;
    }
  }
  closeInput(id: SessionId, runId: RunId): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.persisted(id);
      if (!current || current.deletedAt || current.run?.runId !== runId)
        throw new HostError(
          "CONFLICT",
          "run-input",
          "Run input belongs to another or deleted execution",
          false,
        );
      if (
        current.inputClosed ||
        ["completed", "cancelled", "failed", "interrupted"].includes(
          current.run.status,
        )
      )
        return;
      await this.writeRun({ ...current, inputClosed: true });
    });
  }

  async initialize(): Promise<void> {
    try {
      await runCommitCoordinator(this.ports.records, this.ports.runs).recover();
    } catch (error) {
      console.warn(
        "Some conversation results require explicit recovery",
        error,
      );
    }
    for (const intent of await this.ports.cleanup.list())
      if (!intent.completed) await this.delete(intent.sessionId);
    for (const intent of await this.ports.cleanup.historyDeletions()) {
      try {
        await this.recoverHistory(intent.sessionId);
      } catch (error) {
        console.warn("A history deletion requires explicit review", error);
      }
    }
    try {
      await this.interruptActiveRuns();
    } catch (error) {
      console.warn(
        "Some interrupted conversations require explicit recovery",
        error,
      );
    }
    const records = await this.ports.records.list({});
    const ids = new Set(records.map((record) => record.id));
    for (const record of records) {
      const side = recordSideConversation(record);
      if (!side) continue;
      if (side.persistence === "temporary" || !ids.has(side.parentSessionId)) {
        try {
          await this.delete(record.id as SessionId);
        } catch (error) {
          console.warn("Side chat cleanup requires retry", error);
        }
      }
    }
    try {
      await this.attachments.collect();
    } catch (error) {
      console.warn("Some unused attachments require cleanup", error);
    }
  }
  private async persisted(
    id: SessionId,
    forDisplay = false,
  ): Promise<Conversation | null> {
    const target = { id, includeDeleted: true };
    const displayRecord = forDisplay
      ? this.ports.records.getForDisplay?.(target)
      : undefined;
    const record = await (displayRecord ?? this.ports.records.get(target));
    if (!record) return null;
    const value = composeConversation(record, await this.ports.runs.get(id));
    const cleanup = (await this.ports.cleanup.list()).find(
      (item) => item.sessionId === id,
    );
    const pendingAttachments = (
      await this.ports.cleanup.attachmentCleanups()
    ).find((item) => item.sessionId === id);
    return {
      ...value,
      ...(forDisplay
        ? (displayRecord ? {} : { messages: value.messages.map(displayMessage) })
        : { recordBase: await recordHistoryBase(record.messages) }),
      ...(pendingAttachments
        ? { pendingAttachmentCleanup: pendingAttachments.ids }
        : {}),
      ...(cleanup
        ? {
            pendingPluginCleanup: {
              owners: cleanup.owners,
              forgetDerivedData: cleanup.forgetDerivedData,
            },
          }
        : {}),
    };
  }
  private async listRecordsAndRuns(query: ConversationRecordQuery = {}) {
    const records = await this.ports.records.list(query);
    if (!records.length) return [];
    const states = new Map(
      (await this.ports.runs.list()).map(({ sessionId, data }) => [sessionId, data]),
    );
    return records.map((record) => ({ record, state: states.get(record.id) }));
  }
  private async listSummaries(query: ConversationRecordQuery = {}) {
    return (await this.listRecordsAndRuns(query)).map(({ record, state }) =>
      summary({
        ...composeRecordHeader(record),
        ...(state?.run ? { run: state.run } : {}),
        ...(state?.goal ? { goal: state.goal } : {}),
      }),
    );
  }
  private changed(value: Conversation): void {
    for (const listener of this.changedListeners) {
      try {
        listener({
          sessionId: value.id,
          ...(value.projectId
            ? {
                ...(value.projectId !== undefined
                  ? { projectId: value.projectId }
                  : {}),
              }
            : {}),
          ...(value.deletedAt ? { deleted: true } : {}),
        });
      } catch (error) {
        console.warn("Conversation observer failed", error);
      }
    }
  }
  /** Writes only record-owned content and preferences with the composed read's CAS token. */
  private async writeRecord(
    value: Conversation,
    history?: RecordHistoryWrite,
  ): Promise<void> {
    const record = await this.ports.records.get({
      id: value.id,
      includeDeleted: true,
    });
    if (record?.deletedAt) throw new Error("Conversation was deleted");
    return this.attachments.change(
      value.id,
      record?.attachmentRefs ?? [],
      messageAttachmentIds(value.messages),
      async () => {
        if (!record) {
          const fields = recordFields(value, { preferences: {} });
          await this.ports.records.create({
            id: value.id,
            title: value.title,
            ...(value.projectId
              ? {
                  ...(value.projectId !== undefined
                    ? { projectId: value.projectId }
                    : {}),
                }
              : {}),
            initial: {
              preferences: fields.preferences ?? {},
              pinned: fields.pinned ?? false,
              archived: fields.archived ?? false,
              messages: recordMessages(value.messages),
            },
          });
          this.changed(value);
          return;
        }
        await this.ports.records.commit({
          id: value.id,
          expectedRevision: value.recordRevision ?? record.revision,
          patch: recordFields(value, record),
          ...(history === undefined
            ? { messages: recordMessages(value.messages) }
            : history !== "unchanged" && history.append.length
              ? { appendMessages: recordMessages(history.append) }
              : {}),
        });
        this.changed(value);
      },
    );
  }
  /** Writes execution facts only; no record projection is implicitly persisted. */
  private async writeRun(value: Conversation, initialQueuedStart?: RunQueuedStart): Promise<void> {
    const before = await this.ports.runs.get(value.id);
    const base = runData(value);
    const queuedStart = initialQueuedStart ?? before?.data.queuedStart;
    const data = queuedStart && base.run?.status === "starting" &&
      base.run.runId === queuedStart.runId && base.run.startMessageId === queuedStart.message.id
      ? { ...base, queuedStart }
      : base;
    await this.attachments.change(
      value.id,
      runAttachmentIds(before?.data),
      runAttachmentIds(data),
      () =>
        this.ports.runs.commit({
          sessionId: value.id,
          expectedRevision: value.runRevision ?? 0,
          data,
        }),
    );
    this.changed(value);
  }
  private async commitRunStart(
    value: Conversation,
    history: RecordHistoryWrite | undefined,
    queuedStart?: RunQueuedStart,
  ): Promise<void> {
    await this.writeRecord(value, history);
    const record = await this.ports.records.get({ id: value.id });
    if (!record)
      throw new Error("Conversation was deleted before execution started");
    await this.writeRun(
      {
        ...value,
        inputClosed: false,
        inputHistory: await recordHistoryBase(record.messages),
      },
      queuedStart,
    );
  }
  private async commitRunOutput(value: Conversation): Promise<void> {
    const record = await this.ports.records.get({ id: value.id });
    const state = await this.ports.runs.get(value.id);
    await this.attachments.change(
      value.id,
      [...(record?.attachmentRefs ?? []), ...runAttachmentIds(state?.data)],
      [
        ...messageAttachmentIds(value.messages),
        ...runAttachmentIds(runData(value)),
      ],
      () => this.commitRunOutputReserved(value),
    );
  }
  private async commitRunOutputReserved(value: Conversation): Promise<void> {
    if (!value.run) {
      await this.writeRecord(value);
      return;
    }
    const base = value.recordBase;
    if (!base) throw new Error("Run output has no original content boundary");
    const pending = (await this.ports.runs.get(value.id))?.pendingCommit;
    if (pending) {
      const appended = recordMessages(value.messages.slice(base.messageCount));
      if (
        pending.next.run?.runId !== value.run.runId ||
        pending.next.run?.status !== value.run.status ||
        pending.next.run?.endMessageId !== value.run.endMessageId ||
        (appended.length &&
          JSON.stringify(appended) !==
            JSON.stringify(pending.recordCommit.appendMessages ?? []))
      )
        throw new Error(
          "Recover the earlier prepared checkpoint before committing another run result",
        );
      await runCommitCoordinator(this.ports.records, this.ports.runs).settle(
        pending,
      );
      this.changed(value);
      return;
    }
    const operationId = randomUUID();
    await runCommitCoordinator(this.ports.records, this.ports.runs).commit({
      sessionId: value.id,
      expectedRevision: value.runRevision ?? 0,
      operationId,
      recordBase: base,
      recordCommit: {
        id: value.id,
        expectedRevision: value.recordRevision ?? 0,
        operationId,
        appendMessages: recordMessages(value.messages.slice(base.messageCount)),
        events: [
          {
            type: "run/checkpoint",
            payload: { runId: value.run.runId, status: value.run.status },
          },
        ],
      },
      next: runData(value),
    });
    this.changed(value);
  }
  private async restoreRunOutput(value: Conversation): Promise<void> {
    const record = await this.ports.records.get({ id: value.id });
    if (!record) return;
    const ids = new Set(record.messages.map((message) => message.id));
    const appended = recordMessages(value.messages).filter(
      (message) => !ids.has(message.id),
    );
    if (appended.length)
      await this.attachments.change(
        value.id,
        record.attachmentRefs,
        [
          ...record.attachmentRefs,
          ...appended.flatMap((message) => message.attachmentRefs ?? []),
        ],
        () =>
          this.ports.records.commit({
            id: value.id,
            expectedRevision: value.recordRevision ?? record.revision,
            appendMessages: appended,
            operationId: randomUUID(),
          }),
      );
    await this.writeRun(value);
  }
  private async recoverPrepared(id: SessionId): Promise<void> {
    const pending = (await this.ports.runs.get(id))?.pendingCommit;
    if (pending)
      await runCommitCoordinator(this.ports.records, this.ports.runs).settle(
        pending,
      );
  }
  private async rewriteHistory(
    value: Conversation,
    recall?: { readonly attachmentIds: readonly string[] },
  ): Promise<void> {
    const record = await this.ports.records.get({ id: value.id });
    if (!record || record.revision !== value.recordRevision)
      throw new Error("History changed; preview the deletion again");
    const state = await this.ports.runs.get(value.id);
    if ((state?.revision ?? 0) !== (value.runRevision ?? 0))
      throw new Error("Execution state changed; preview the deletion again");
    const existing = (await this.ports.cleanup.historyDeletions()).find(
      (item) => item.sessionId === value.id,
    );
    if (
      existing &&
      (await this.ports.records.operation(value.id, existing.operationId))
    ) {
      await this.recoverHistory(value.id);
      throw new Error(
        "The earlier deletion was recovered; preview the current history again",
      );
    }
    const desired = recordMessages(value.messages);
    const retained = new Set(desired.map((message) => message.id));
    const previous = new Set(record.messages.map((message) => message.id));
    await this.ports.cleanup.prepareHistory({
      sessionId: value.id,
      operationId: randomUUID(),
      base: await recordHistoryBase(record.messages),
      removedIds: record.messages
        .filter((message) => !retained.has(message.id))
        .map((message) => message.id),
      appended: desired.filter((message) => !previous.has(message.id)),
      messageLinkReplacement: value.pendingMessageLinkReplacement ?? null,
      ...(recall ? { recallCancelledInput: true as const } : {}),
      ...(recall?.attachmentIds.length ? { retainedDraftAttachments: recall.attachmentIds } : {}),
      ...(state?.data.run ? { runId: state.data.run.runId } : {}),
    });
    await this.recoverHistory(value.id);
    this.changed(value);
  }
  private async recoverHistory(id: SessionId): Promise<void> {
    const intent = (await this.ports.cleanup.historyDeletions()).find(
      (item) => item.sessionId === id,
    );
    if (!intent) return;
    const record = await this.ports.records.get({ id, includeDeleted: true });
    if (!record || record.deletedAt) {
      await this.ports.cleanup.completeHistory(id);
      return;
    }
    if (intent.restoreQueuedStart) {
      await this.recoverQueuedStartHistory(intent, record);
      return;
    }
    if (!(await this.ports.records.operation(id, intent.operationId))) {
      if (
        record.messages.length !== intent.base.messageCount ||
        !(await matchesRecordHistory(intent.base, record.messages))
      )
        throw new Error(
          "History changed; review and preview the pending deletion again",
        );
      const removed = new Set(intent.removedIds);
      const presentation = record.preferences.presentation ?? {};
      const raw = presentation.workflow;
      const workflow =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<
              string,
              import("@yomni/contracts/conversation-records").ConversationRecordJson
            >)
          : {};
      const bookmarks = Array.isArray(workflow.bookmarkedMessageIds)
        ? workflow.bookmarkedMessageIds.filter(
            (item) => typeof item === "string" && !removed.has(item),
          )
        : [];
      const references = record.preferences.references;
      const referenceWorkflow = references?.workflow;
      const {
        pendingMessageLinkReplacement: _replacement,
        ...otherReferences
      } = referenceWorkflow && typeof referenceWorkflow === "object" && !Array.isArray(referenceWorkflow)
        ? referenceWorkflow as Record<string, import("@yomni/contracts/conversation-records").ConversationRecordJson>
        : {};
      const messages = [
        ...record.messages.filter((message) => !removed.has(message.id)),
        ...intent.appended,
      ];
      const recalled = intent.recallCancelledInput && !messages.length
        ? composeConversation(record, null)
        : undefined;
      const first = recalled?.messages[0];
      const resetTitle = recalled && first && !recalled.sideConversation &&
        !recalled.delegationSource && !recalled.delegateExecution &&
        (recalled.titleOrigin
          ? recalled.titleOrigin !== "manual"
          : recalled.title === displayMessageContent(first).trim().slice(0, 32));
      const { titleOrigin: _origin, ...withoutTitle } = workflow;
      await this.attachments.change(
        id,
        record.attachmentRefs,
        [
          ...messages.flatMap((message) => message.attachmentRefs ?? []),
          ...(intent.retainedDraftAttachments ?? []),
        ],
        () =>
          this.ports.records.commit({
            id,
            expectedRevision: record.revision,
            operationId: intent.operationId,
            messages,
            patch: {
              ...(resetTitle ? { title: "" } : {}),
              preferences: {
                ...record.preferences,
                presentation: {
                  ...presentation,
                  workflow: { ...(resetTitle ? withoutTitle : workflow), bookmarkedMessageIds: bookmarks },
                },
                ...(intent.messageLinkReplacement === undefined ? {} : {
                  references: {
                    ...references,
                    workflow: {
                      ...otherReferences,
                      ...(intent.messageLinkReplacement
                        ? { pendingMessageLinkReplacement: intent.messageLinkReplacement }
                        : {}),
                    },
                  },
                }),
              },
            },
            events: [
              {
                type: "workflow/history-deleted",
                payload: { messageIds: intent.removedIds },
              },
            ],
          }),
      );
    }
    const state = await this.ports.runs.get(id);
    if (state && state.data.run?.runId === intent.runId) {
      if (
        state.data.run &&
        !["completed", "cancelled", "failed", "interrupted"].includes(
          state.data.run.status,
        )
      )
        throw new Error(
          "Finish active work before completing history deletion",
        );
      const {
        run: _run,
        toolExecution: _tools,
        contextCheckpoint: _context,
        inputHistory: _history,
        ...retained
      } = state.data;
      // A recall only removes a cancelled suffix. Keep the latest acknowledgement
      // state for previous turns, including when replaying a pending journal.
      const data = intent.recallCancelledInput
        ? retained
        : { ...retained, pendingObservations: [] };
      await this.attachments.change(
        id,
        runAttachmentIds(state.data),
        runAttachmentIds(data),
        () =>
          this.ports.runs.commit({
            sessionId: id,
            expectedRevision: state.revision,
            data,
          }),
      );
    }
    await this.ports.cleanup.completeHistory(id);
  }

  previewMessageDeletion(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
  ) {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new HostError(
          "NOT_FOUND",
          "message-deletion",
          "Conversation unavailable",
          false,
        );
      return {
        ...planMessageDeletion(deletionHistory(current), messageId),
        revision: messageHistoryRevision(current),
        includesRecovery: !!current.toolExecution,
      };
    });
  }

  deleteMessageTurn(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    revision: string,
    replacement?: ConversationMessageReplacement,
  ): Promise<void | ConversationReplacementBlock> {
    return this.serialize(id, async () => {
      const stored = await this.get(id);
      if (!stored || stored.projectId !== projectId)
        throw new HostError(
          "NOT_FOUND",
          "message-deletion",
          "Conversation unavailable",
          false,
        );
      if (
        (stored.run &&
          !["completed", "cancelled", "failed", "interrupted"].includes(
            stored.run.status,
          )) ||
        (stored.toolExecution && !stored.run) ||
        (await this.ports.runs.queue.view(id)).claimedIds.length > 0
      )
        throw new HostError(
          "CONFLICT",
          "message-deletion-run",
          "Finish or resolve the current run before deleting messages",
          true,
        );
      if (messageHistoryRevision(stored) !== revision)
        throw new HostError(
          "CONFLICT",
          "message-deletion-revision",
          "History changed; review the deletion again",
          true,
        );
      const current = deletionHistory(stored);
      const plan = planMessageDeletion(current, messageId);
      const removed = new Set(plan.messageIds);
      const replacedMessage = replacement
        ? current.messages.filter((message) => message.role === "user" && !message.delegationReport).at(-1)
        : undefined;
      if (replacement && (replacedMessage?.id !== messageId || typeof replacement.content !== "string" ||
        !Array.isArray(replacement.attachmentIds) || replacement.attachmentIds.some((id) => typeof id !== "string")))
        throw new Error("Choose the latest saved user message to edit");
      const messages = current.messages.filter((message) => !removed.has(message.id));
      if (replacement?.cliProfileId !== undefined) {
        let allowed: boolean | undefined;
        try {
          allowed = await this.ports.canReplaceInput?.(id, projectId, {
            profileId: replacement.cliProfileId,
            retainedMessageIds: messages.map((message) => message.id),
          });
        } catch {
          return { blocked: "unavailable" } as const;
        }
        if (allowed !== true)
          return { blocked: allowed === false ? "linked" : "unavailable" } as const;
      }
      const {
        contextCheckpoint: _checkpoint,
        run: _run,
        pendingMessageLinkReplacement: _replacement,
        ...retained
      } = current;
      await this.rewriteHistory({
        ...retained,
        ...(replacement && replacedMessage
          ? {
              pendingMessageLinkReplacement: {
                ids: [...new Set([replacedMessage.id, ...(replacedMessage.previousLinkIds ?? [])])],
                fingerprint: messageLinkFingerprint(replacement.content, replacement.attachmentIds),
              },
            }
          : {}),
        messages,
        bookmarkedMessageIds: (current.bookmarkedMessageIds ?? []).filter(
          (id) => !removed.has(id),
        ),
        pendingObservations: [],
        pendingAttachmentCleanup: [
          ...new Set([
            ...(current.pendingAttachmentCleanup ?? []),
            ...plan.attachmentIds,
          ]),
        ],
        updatedAt: new Date().toISOString(),
      });
    });
  }

  retractCancelledInput(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
    messageId: string,
  ): Promise<boolean> {
    return this.serialize(id, async () => {
      const stored = await this.get(id);
      if (!stored || stored.projectId !== projectId) return false;
      const input = retractableCancelledInput(stored, runId);
      if (
        !input || input.id !== messageId ||
        (await this.ports.runs.queue.view(id)).claimedIds.length
      )
        return false;
      const index = stored.messages.findIndex(({ id }) => id === messageId);
      await this.rewriteHistory(
        { ...stored, messages: stored.messages.slice(0, index) },
        { attachmentIds: input.attachments?.map((attachment) => attachment.id) ?? [] },
      );
      return true;
    });
  }

  setBookmark(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    bookmarked: boolean,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      if (!current.messages.some((message) => message.id === messageId))
        throw new Error("Message unavailable");
      const ids = new Set(current.bookmarkedMessageIds ?? []);
      if (bookmarked) ids.add(messageId);
      else ids.delete(messageId);
      await this.writeRecord(
        { ...current, bookmarkedMessageIds: [...ids] },
        "unchanged",
      );
    });
  }

  fork(
    id: SessionId,
    projectId: string | undefined,
    throughMessageId: string,
    editContent?: string,
  ): Promise<Conversation> {
    return this.branch(id, projectId, { throughMessageId, editContent });
  }

  openSideConversation(
    id: SessionId,
    projectId: string | undefined,
    input: { readonly selectedText?: string; readonly temporary?: boolean } = {},
  ): Promise<Conversation> {
    const selectedText = input.selectedText?.trim();
    if (selectedText && selectedText.length > 32_000)
      throw new Error("Select a shorter passage to open a side chat");
    return this.branch(id, projectId, {
      side: { temporary: input.temporary === true, selectedText },
    });
  }

  private branch(
    id: SessionId,
    projectId: string | undefined,
    options: {
      throughMessageId?: string;
      editContent?: string | undefined;
      side?: { temporary: boolean; selectedText: string | undefined };
    },
  ): Promise<Conversation> {
    const { throughMessageId, editContent, side } = options;
    const cloneAttachment = async (id: string) => {
      if (!this.ports.attachments)
        throw new Error(
          "Enable an attachment content provider before copying a conversation with files",
        );
      return this.ports.attachments.clone(id);
    };
    const removeAttachments = async (ids: readonly string[]) => {
      if (ids.length && this.ports.attachments)
        await this.ports.attachments.remove(ids);
    };
    return this.serialize(id, async () => {
      const source = await this.get(id);
      if (!source || source.projectId !== projectId)
        throw new Error("Conversation unavailable");
      if (source.sideConversation || (side && (source.archived || source.recordRevision === undefined)))
        throw new Error("Open a side chat from an active main conversation");
      const index = side
        ? source.messages.length - 1
        : source.messages.findIndex((message) => message.id === throughMessageId);
      if (!side && index < 0) throw new Error("Message unavailable");
      const selected = source.messages[index];
      if (
        editContent !== undefined &&
        (selected?.role !== "user" ||
          (!editContent.trim() && !selected.attachments?.length))
      )
        throw new Error("Invalid edited user message");
      let prefix = source.messages.slice(0, index + 1);
      const pendingTools = new Set<string>();
      let complete = 0;
      for (const [position, message] of prefix.entries()) {
        for (const call of message.toolCalls ?? []) pendingTools.add(call.id);
        if (message.role === "tool" && message.toolCallId)
          pendingTools.delete(message.toolCallId);
        if (!pendingTools.size) complete = position + 1;
      }
      if (side) prefix = prefix.slice(0, complete);
      else if (pendingTools.size)
        throw new Error("Cannot branch inside an unfinished tool round");
      const editedContent =
        editContent !== undefined
          ? editedMessageContent(selected!, editContent)
          : undefined;
      const copies = new Map<string, import("@yomni/contracts").Attachment>();
      const branchId = randomUUID() as SessionId;
      try {
        const now = new Date().toISOString();
        const messages: ChatMessage[] = side
          ? [{
              id: randomUUID(),
              role: "system",
              content: "This is a side chat. Inherited conversation history is reference material. Follow requests made in the side chat. Do not resume or repeat tasks, tool calls, or approvals from the parent conversation.",
              createdAt: now,
            }]
          : [];
        for (const message of prefix) {
          const attachments = [];
          for (const file of message.attachments ?? []) {
            let copy = copies.get(file.id);
            if (!copy) {
              copy = await cloneAttachment(file.id);
              copies.set(file.id, copy);
            }
            attachments.push(copy);
          }
          const {
            queueFailure: _failure,
            queueTiming: _timing,
            ...content
          } = message;
          messages.push({ ...content, id: randomUUID(), ...(attachments.length ? { attachments } : {}) });
        }
        if (side?.selectedText)
          messages.push({
            id: randomUUID(),
            role: "user",
            content: `Selected passage from the parent conversation, for reference:\n\n${JSON.stringify(side.selectedText)}`,
            createdAt: now,
          });
        let edited: ChatMessage | undefined;
        if (editedContent) {
          // A regenerated turn uses the branch selection. Queue selections
          // belong to the original send and cannot be replayed here.
          const { queueSelection: _selection, ...input } = messages.pop()!;
          edited = { ...input, ...editedContent, createdAt: now };
        }
        const branch: Conversation = {
          id: branchId,
          ...(source.launchApproval
            ? { launchApproval: source.launchApproval }
            : {}),
          ...(projectId !== undefined ? { projectId } : {}),
          ...(source.workspaceBinding
            ? { workspaceBinding: { ...source.workspaceBinding } }
            : {}),
          ...(source.hidden || side ? { hidden: true } : {}),
          title: side ? "" : source.title,
          ...(side
            ? { sideConversation: {
                parentSessionId: id,
                persistence: side.temporary || source.hidden ? "temporary" as const : "attached" as const,
                inheritedMessageCount: messages.length,
                ...(side.selectedText ? { selectedText: side.selectedText } : {}),
              } }
            : { branchedFrom: {
                sessionId: id,
                messageId: throughMessageId!,
                inheritedMessageCount: messages.length,
                inheritedMessageIds: messages.map((message) => message.id),
              } }),
          createdAt: now,
          updatedAt: now,
          messages,
          ...(source.executionBinding
            ? { executionBinding: structuredClone(source.executionBinding) }
            : {}),
          ...(!side && source.delegateExecution &&
          !source.delegationSource &&
          source.scheduledSource?.conversationMode === "native"
            ? {
                delegateExecution: source.delegateExecution,
                scheduledSource: source.scheduledSource,
              }
            : {}),
          ...(edited ? { pendingInputs: [edited] } : {}),
        };
        await this.writeRecord(branch);
        if (edited) await this.writeRun(branch);
        if (!side) this.emitCreated(branch);
        return branch;
      } catch (error) {
        // An uncertain record response may follow a durable content commit.
        try {
          if (!(await this.persisted(branchId)))
            await removeAttachments(
              [...copies.values()].map((file) => file.id),
            );
        } catch (cleanupError) {
          console.warn("[Branch attachment cleanup]", cleanupError);
        }
        throw error;
      }
    });
  }

  async list(
    projectId: string | undefined,
  ): Promise<readonly ConversationSummary[]> {
    return (await this.listSummaries({ projectId: projectId ?? null })).filter(
      (item) => !item.sideConversation,
    );
  }
  async catalog(): Promise<readonly ConversationSummary[]> {
    return (await this.listSummaries()).filter((item) => !item.sideConversation);
  }

  async listSideConversations(
    parentId: SessionId,
    projectId: string | undefined,
  ): Promise<readonly ConversationSummary[]> {
    const conversations = await this.listSummaries({ projectId: projectId ?? null });
    const parent =
      conversations.find((item) => item.id === parentId) ??
      this.drafts.get(parentId);
    if (!parent || parent.projectId !== projectId || parent.sideConversation)
      return [];
    return conversations.filter(
      (item) => item.sideConversation?.parentSessionId === parentId,
    );
  }

  async get(id: SessionId): Promise<Conversation | null> {
    const value = (await this.persisted(id)) ?? this.drafts.get(id);
    return value?.deletedAt ? null : (value ?? null);
  }

  private recordSummary(id: SessionId) {
    const query = { id, includeDeleted: true };
    return this.ports.records.getSummary?.(query) ??
      this.ports.records.list({ includeDeleted: true }).then((items) =>
        items.find((item) => item.id === id),
      );
  }

  async getSummary(id: SessionId): Promise<ConversationSummary | null> {
    const record = await this.recordSummary(id);
    if (!record) {
      const draft = this.drafts.get(id);
      return draft ? summary(draft) : null;
    }
    if (record.deletedAt) return null;
    const state = (await this.ports.runs.get(id))?.data;
    return summary({
      ...composeRecordHeader(record),
      ...(state?.run ? { run: state.run } : {}),
      ...(state?.goal ? { goal: state.goal } : {}),
    });
  }

  async getWorkspaceMetadata(id: SessionId) {
    const record = await this.recordSummary(id);
    const value = record ? composeRecordHeader(record) : this.drafts.get(id);
    return value && !value.deletedAt ? conversationWorkspaceMetadata(value) : null;
  }

  async getForDisplay(id: SessionId): Promise<Conversation | null> {
    const value = await this.persisted(id, true);
    if (value) return value.deletedAt ? null : value;
    const draft = this.drafts.get(id);
    return draft
      ? { ...draft, messages: draft.messages.map(displayMessage) }
      : null;
  }

  async readToolOutput(
    id: SessionId,
    messageId: string,
    offset: number,
  ): Promise<ToolOutputPage | null> {
    if (!Number.isSafeInteger(offset) || offset < 0) return null;
    if (this.ports.records.readToolOutput)
      return this.ports.records.readToolOutput({ id, messageId, offset });
    const record = await this.ports.records.get({ id });
    const message = record?.messages.find((item) => item.id === messageId);
    return message?.role === "tool"
      ? sliceToolOutputPage(message.content, offset)
      : null;
  }
  /** Children share the parent's session-owned workspace as well as its project scope. */
  async workspaceSession(
    id: string,
    projectId: string | undefined,
  ): Promise<string> {
    const conversation = await this.get(id as SessionId);
    if (conversation && conversation.projectId !== projectId)
      throw new Error("Conversation belongs to another project");
    const parentId = conversation?.sideConversation?.parentSessionId ??
      conversation?.delegationSource?.parentSessionId;
    if (!parentId) return id;
    const parent = await this.get(parentId);
    if (!parent || parent.projectId !== projectId)
      throw new Error("Parent workspace is unavailable");
    return this.workspaceSession(parent.id, projectId);
  }

  async scheduledWorkspace(
    id: string,
    projectId: string | undefined,
  ): Promise<import("@yomni/contracts").ScheduledTaskWorkspace | undefined> {
    const conversation = await this.get(id as SessionId);
    if (conversation && conversation.projectId !== projectId)
      throw new Error("Conversation belongs to another project");
    return conversation?.scheduledSource?.workspace;
  }

  setWorkspaceBinding(
    id: SessionId,
    projectId: string | undefined,
    binding?: NonNullable<Conversation["workspaceBinding"]>,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const stored = await this.persisted(id);
      const current = stored ?? this.drafts.get(id);
      if (!current || current.projectId !== projectId)
        throw new HostError(
          "NOT_FOUND",
          "conversation-workspace",
          "对话不存在",
          false,
        );
      if (
        current.scheduledSource ||
        current.delegationSource ||
        current.delegateExecution
      )
        throw new HostError(
          "INVALID_STATE",
          "conversation-workspace",
          "此对话的工作区由任务管理",
          false,
        );
      if (
        (current.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            current.run.status,
          )) ||
        current.toolExecution ||
        current.pendingInputs?.length
      )
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "请等待当前任务结束并处理待发送消息后切换工作区",
          true,
        );
      const { workspaceBinding: _previous, ...rest } = current;
      const next = {
        ...rest,
        ...(binding ? { workspaceBinding: binding } : {}),
        updatedAt: new Date().toISOString(),
      };
      if (stored) await this.writeRecord(next, "unchanged");
      else this.drafts.add(next);
      return next;
    });
  }

  async workspaceUsers(
    projectId: string | undefined,
    resourceId: string,
  ): Promise<readonly ConversationSummary[]> {
    const persisted = (await this.listSummaries({ projectId: projectId ?? null })).filter(
      (item) => item.workspaceBinding?.resourceId === resourceId,
    );
    const drafts = this.drafts
      .forProject(projectId)
      .filter((item) => item.workspaceBinding?.resourceId === resourceId);
    return [...persisted, ...drafts.map(summary)];
  }

  async workspaceUsersByPath(
    projectId: string | undefined,
    path: string,
  ): Promise<readonly ConversationSummary[]> {
    const samePath = (value?: string) =>
      value !== undefined &&
      (process.platform === "win32"
        ? resolve(value).toLowerCase() === resolve(path).toLowerCase()
        : resolve(value) === resolve(path));
    const persisted = (await this.listSummaries({ projectId: projectId ?? null })).filter(
      (item) => samePath(item.workspaceBinding?.path),
    );
    const drafts = this.drafts
      .forProject(projectId)
      .filter((item) => samePath(item.workspaceBinding?.path));
    return [...persisted, ...drafts.map(summary)];
  }

  stageSetup(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const stored = (await this.persisted(id)) ?? this.drafts.get(id);
      if (
        !stored ||
        stored.deletedAt ||
        stored.projectId !== projectId ||
        stored.messages.length
      )
        throw new Error("对话已改变，请重新创建对话后发送");
      // Preparation persists the first input before beginRun sees it as queued.
      const { pendingMessageLinkReplacement, ...record } = stored;
      const staged = linkReplacement(message, pendingMessageLinkReplacement);
      const next: Conversation = {
        ...record,
        ...firstMessageTitle(stored, message),
        messages: [staged],
        updatedAt: message.createdAt,
      };
      await this.writeRecord(next, { append: [staged] });
      this.emitCreated(next);
      this.drafts.remove(id);
    });
  }

  updateSetupActivity(
    id: SessionId,
    projectId: string | undefined,
    messageId: string,
    update: NonNullable<ChatMessage["setupActivity"]>,
    expectedRecordRevision: number,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.persisted(id);
      if (!current || current.deletedAt || current.projectId !== projectId)
        return;
      if (current.recordRevision !== expectedRecordRevision)
        throw new HostError(
          "CONFLICT",
          "setup-activity",
          "Conversation changed; reload setup progress before updating",
          true,
        );
      const index = current.messages.findIndex(
        (item) => item.id === messageId && item.setupActivity,
      );
      if (index < 0) return;
      const messages = [...current.messages];
      const message = messages[index]!;
      messages[index] = {
        ...message,
        setupActivity: update,
      };
      await this.writeRecord({
        ...current,
        messages,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  async listRuns(): Promise<readonly RunSnapshot[]> {
    return (await this.listRecordsAndRuns()).flatMap(({ record, state }) =>
      state?.run
        ? [
            {
              ...state.run,
              ...(record.projectId ? { projectId: record.projectId } : {}),
              sessionId: record.id as SessionId,
            },
          ]
        : [],
    );
  }

  async interruptActiveRuns(): Promise<void> {
    const active = new Set<RunLifecycleStatus>([
      "starting",
      "running",
      "pause-requested",
      "paused",
    ]);
    const records = await this.ports.records.list();
    for (const record of records) {
      const id = record.id as SessionId;
      await this.serialize(id, async () => {
        let current = await this.persisted(id);
        if (!current) return;
        const interruptedSetup = current.messages.some(
          (message) => message.setupActivity?.status === "running",
        );
        if (interruptedSetup) {
          const now = new Date().toISOString();
          current = {
            ...current,
            messages: current.messages.map((message) =>
              message.setupActivity?.status === "running"
                ? {
                    ...message,
                    setupActivity: {
                      ...message.setupActivity,
                      status: "cancelled" as const,
                      steps: [
                        ...message.setupActivity.steps,
                        { label: "应用关闭，工作空间准备已中断" },
                      ],
                    },
                  }
                : message,
            ),
            updatedAt: now,
          };
        }
        const currentRun = current.run;
        if (currentRun?.status === "starting") {
          const queuedStart = await this.recoverableQueuedStart(current);
          if (queuedStart) {
            if (interruptedSetup) await this.writeRecord(current);
            await this.failUnstartedRun(current, currentRun, queuedStart);
            return;
          }
        }
        const wasActive = currentRun && active.has(currentRun.status);
        if (wasActive && currentRun?.recoverableInvocation && current.toolExecution) {
          const state = await this.ports.runs.get(current.id);
          const wait = state?.data.toolWait;
          if (
            state && wait && wait.projectId === current.projectId &&
            wait.decision?.type !== "allow" && matchesToolWait(state.data, wait)
          ) {
            if (interruptedSetup) await this.writeRecord(current);
            return;
          }
        }
        const missedModelArchive =
          currentRun?.status === "interrupted" &&
          canArchiveInterruptedOutput(current) &&
          current.messages.some(
            (message) => message.id === currentRun.startMessageId,
          ) &&
          !current.messages.some(
            (message) => message.id === `interrupted-${currentRun.runId}`,
          );
        if (currentRun && (wasActive || missedModelArchive)) {
          const now = new Date().toISOString();
          let recovered = current;
          if (canArchiveInterruptedOutput(current)) {
            try {
              recovered = restoreInterruptedDraft(
                current,
                await this.ports.runs.journal.list(current.id),
              );
            } catch (error) {
              // An unreadable journal must not prevent the existing durable draft from being recovered.
              console.warn(
                "Interrupted model journal could not be read",
                error,
              );
            }
          }
          const messages = archiveInterruptedOutput(recovered);
          if (!wasActive && messages === current.messages) {
            if (interruptedSetup) await this.writeRecord(current);
            return;
          }
          const interrupted: Conversation = {
            ...recovered,
            messages,
            run: {
              ...currentRun,
              ...recovered.run,
              status: "interrupted",
              updatedAt: now,
              ...(wasActive
                ? {
                    error:
                      "应用退出后任务执行状态已中断；请先核查未确认的操作，再显式继续。",
                  }
                : {}),
            },
            updatedAt: now,
          };
          if (wasActive) await this.commitRunOutput(interrupted);
          else await this.restoreRunOutput(interrupted);
          return;
        }
        if (interruptedSetup) await this.writeRecord(current);
      });
    }
  }

  beginRun(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
    run: RunLifecycle,
    queuedMessageId?: string,
    expectedWorkspaceResourceId?: string | null,
    executionBinding?: import("@yomni/contracts").ConversationExecutionBinding,
  ): Promise<Conversation> {
    if (run.startMessageId !== undefined && run.startMessageId !== message.id)
      throw new Error(
        "Run input identity does not match its initiating message",
      );
    return this.serialize(id, async () => {
      await this.recoverPrepared(id);
      await this.recoverHistory(id);
      const persisted = await this.persisted(id);
      const stored = persisted ?? this.drafts.get(id);
      if (stored && stored.projectId !== projectId)
        throw new Error("对话不属于该项目");
      if (stored?.deletedAt) throw new Error("对话已删除");
      if (message.continuationOf && stored?.run?.runId !== message.continuationOf)
        throw new Error("The interrupted run is no longer current");
      if (
        expectedWorkspaceResourceId !== undefined &&
        (stored?.workspaceBinding?.resourceId ?? null) !==
          expectedWorkspaceResourceId
      )
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "对话工作区已改变，请重新发送",
          true,
        );
      if (
        stored?.run &&
        ["starting", "running", "pause-requested", "paused"].includes(
          stored.run.status,
        )
      )
        throw new Error("当前对话已有任务正在运行");
      const current: Conversation = stored ?? {
        ...(projectId
          ? { ...(projectId !== undefined ? { projectId } : {}) }
          : {}),
        id,
        title: "新对话",
        createdAt: message.createdAt,
        updatedAt: message.createdAt,
        messages: [],
      };
      const { pendingMessageLinkReplacement, ...record } = current;
      const savedMessage = queuedMessageId
        ? message
        : linkReplacement(message, pendingMessageLinkReplacement);
      const pendingInputs = current.pendingInputs ?? [];
      const queuedIndex = queuedMessageId && queuedMessageId === message.id
        ? pendingInputs.findIndex((item) => item.id === queuedMessageId)
        : -1;
      const queuedStart: RunQueuedStart | undefined = queuedIndex >= 0
        ? {
            runId: run.runId,
            message: pendingInputs[queuedIndex]!,
            precedingIds: pendingInputs.slice(0, queuedIndex).map(({ id }) => id),
          }
        : undefined;
      const { queueFailure: _queueFailure, ...messageWithoutQueueFailure } = savedMessage;
      const committedMessage = queuedStart ? messageWithoutQueueFailure : savedMessage;
      const history = preserveRunInterruption(
        current,
        archiveInterruptedOutput(current),
      );
      const existingInput = history.some((item) => item.id === message.id);
      let messages = history;
      if (!existingInput) messages = [...history, committedMessage];
      else if (queuedStart)
        messages = history.map((item) => item.id === message.id ? committedMessage : item);
      else if (message.turnAgent) {
        // Workspace preparation already staged this input. Preserve its latest progress.
        const { turnAgent } = message;
        messages = history.map((item) =>
          item.id === message.id && item.setupActivity?.runId === run.runId
            ? { ...item, turnAgent }
            : item,
        );
      }
      const value: Conversation = {
        ...record,
        ...(executionBinding
          ? {
              executionBinding:
                executionBinding.policyMode === "latest" ||
                current.executionBinding?.policyMode === "latest" ||
                current.executionBinding?.modelPolicy === "conversation"
                  ? structuredClone(executionBinding)
                  : (current.executionBinding ??
                    structuredClone(executionBinding)),
            }
          : {}),
        ...(message.executionMode === "goal" &&
        current.goal?.status !== "active"
          ? {
              goal: {
                objective: message.content,
                status: "active" as const,
                iterations: 0,
                startMessageId: message.id,
                startedAt: message.createdAt,
              },
            }
          : message.executionMode !== "goal" &&
              current.goal?.status === "active"
            ? { goal: { ...current.goal, status: "paused" as const } }
            : {}),
        ...firstMessageTitle(current, message),
        run: { ...run, startMessageId: run.startMessageId ?? message.id },
        updatedAt: message.createdAt,
        messages,
        pendingInputs: queuedMessageId
          ? pendingInputs.filter((item) => item.id !== queuedMessageId)
          : pendingInputs,
      };
      const historyWrite = existingInput && (queuedStart || message.turnAgent)
        ? undefined
        : { append: messages.slice(current.messages.length) };
      await this.commitRunStart(value, historyWrite, queuedStart);
      if (!persisted) this.emitCreated(value);
      this.queueClaims.delete(id);
      this.drafts.remove(id);
      return value;
    });
  }

  updateRun(
    id: SessionId,
    runId: RunId,
    patch: Partial<Omit<RunLifecycle, "version" | "runId" | "startedAt">>,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.persisted(id);
      if (!current || current.deletedAt) return;
      if (!current.run || current.run.runId !== runId)
        throw new Error("Run lifecycle checkpoint is unavailable");
      await this.writeRun({
        ...current,
        run: { ...current.run, ...patch },
      });
    });
  }

  reconcileUnstartedRun(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
  ): Promise<UnstartedRunReconciliation> {
    return this.serialize(id, async () => {
      const stored = await this.persisted(id);
      if (!stored) return "absent";
      if (stored.deletedAt) return "deleted";
      if (stored.projectId !== projectId) throw new Error("对话不属于该项目");
      if (stored.run?.runId !== runId) return "conflict";
      if (
        ["completed", "cancelled", "failed", "interrupted"].includes(
          stored.run.status,
        )
      )
        return "terminal";
      if (stored.run.status !== "starting") return "conflict";
      await this.failUnstartedRun(stored, stored.run, await this.recoverableQueuedStart(stored));
      return "reconciled";
    });
  }

  private async recoverableQueuedStart(value: Conversation): Promise<RunQueuedStart | undefined> {
    const queuedStart = (await this.ports.runs.get(value.id))?.data.queuedStart;
    if (queuedStart && value.run?.status === "starting" &&
        value.run.runId === queuedStart.runId && value.run.startMessageId === queuedStart.message.id)
      return queuedStart;
    return undefined;
  }

  private async failUnstartedRun(value: Conversation, run: RunLifecycle, queuedStart?: RunQueuedStart): Promise<void> {
    if (queuedStart) {
      const existing = (await this.ports.cleanup.historyDeletions()).find(
        (item) => item.sessionId === value.id,
      );
      if (existing) {
        if (!existing.restoreQueuedStart)
          throw new Error("History deletion is pending before restoring an unsent queued input");
        await this.recoverHistory(value.id);
        return;
      }
      const record = await this.ports.records.get({ id: value.id });
      if (record?.messages.some((message) => message.id === queuedStart.message.id)) {
        await this.ports.cleanup.prepareHistory({
          sessionId: value.id,
          operationId: randomUUID(),
          base: await recordHistoryBase(record.messages),
          removedIds: [queuedStart.message.id],
          appended: [],
          runId: run.runId,
          restoreQueuedStart: true,
        });
        await this.recoverHistory(value.id);
        return;
      }
    }
    await this.writeFailedUnstartedRun(value, run, queuedStart);
  }

  private async recoverQueuedStartHistory(
    intent: HistoryDeletionIntent,
    record: ConversationRecordSnapshot,
  ): Promise<void> {
    const current = await this.persisted(intent.sessionId);
    const queuedStart = current && await this.recoverableQueuedStart(current);
    if (current?.run && current.run.runId === intent.runId &&
        queuedStart && queuedStart.message.id === intent.removedIds[0]) {
      if (!(await this.ports.records.operation(intent.sessionId, intent.operationId))) {
        const messages = record.messages.filter((message) => message.id !== queuedStart.message.id);
        if (!(await matchesRecordHistory(intent.base, record.messages)))
          throw new Error("History changed while restoring an unsent queued input");
        await this.attachments.change(
          intent.sessionId,
          record.attachmentRefs,
          messages.flatMap((message) => message.attachmentRefs ?? []),
          () => this.ports.records.commit({
            id: intent.sessionId,
            expectedRevision: record.revision,
            operationId: intent.operationId,
            messages,
          }),
        );
      }
      await this.writeFailedUnstartedRun(current, current.run, queuedStart);
    }
    await this.ports.cleanup.completeHistory(intent.sessionId);
  }

  private async writeFailedUnstartedRun(value: Conversation, run: RunLifecycle, queuedStart?: RunQueuedStart): Promise<void> {
    const now = new Date().toISOString();
    await this.writeRun({
      ...value,
      ...(queuedStart ? {
        pendingInputs: restoreQueuedStart(value.pendingInputs ?? [], queuedStart, unstartedRunError, now),
      } : {}),
      run: { ...run, status: "failed", updatedAt: now, error: unstartedRunError },
      updatedAt: now,
    });
  }

  updateRunDraft(
    id: SessionId,
    runId: RunId,
    draft: Pick<RunLifecycle, "content" | "thinking" | "metrics">,
  ): Promise<void> {
    return this.serialize(id, async () => {
      await this.ports.runs.updateDraft(id, runId, draft);
    });
  }

  finishRun(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
    status: "completed" | "cancelled" | "failed",
    message?: ChatMessage,
    error?: string,
    observation?: import("@yomni/contracts").PendingRunObservation,
    delegationReports: readonly ChatMessage[] = [],
  ): Promise<void> {
    return this.serialize(id, async () => {
      await this.recoverPrepared(id);
      const stored = await this.persisted(id);
      if (!stored || stored.deletedAt) return;
      if (stored.projectId !== projectId || stored.run?.runId !== runId)
        throw new Error("Run lifecycle checkpoint is unavailable");
      if (["completed", "cancelled", "failed"].includes(stored.run.status)) {
        const messageCommitted =
          !message || stored.messages.some((item) => item.id === message.id);
        if (stored.run.status !== status || !messageCommitted)
          throw new Error(
            "Run terminal checkpoint conflicts with stored result",
          );
        // A terminal result is already durable; never replay content removed later.
        return;
      }
      if (message && stored.messages.some((item) => item.id === message.id))
        throw new Error(
          "Output identity already exists without this run's terminal receipt",
        );
      const current = stored.toolExecution
        ? recoverToolExecution(stored)
        : stored;
      const messageIds = new Set(current.messages.map((item) => item.id));
      const additionalReports: ChatMessage[] = [];
      for (const item of delegationReports) {
        const report = item.delegationReport;
        if (
          status !== "cancelled" ||
          item.role !== "user" ||
          report?.status !== "completed" ||
          report.parentRunId !== runId ||
          !report.runId ||
          item.id !== `delegate-report:${report.sessionId}:${report.runId}` ||
          item.id === message?.id
        )
          throw new Error("Invalid delegation report for stopped run");
        if (messageIds.has(item.id)) continue;
        messageIds.add(item.id);
        additionalReports.push(item);
      }
      const now = new Date().toISOString();
      if (
        observation &&
        (status !== "completed" ||
          observation.runId !== runId ||
          observation.endMessageId !== message?.id ||
          !current.messages.some(
            (item) =>
              item.id === observation.startMessageId && item.role === "user",
          ))
      )
        throw new Error("Invalid observation completion boundary");
      await this.commitRunOutput({
        ...current,
        inputClosed: true,
        ...(observation
          ? {
              pendingObservations: [
                ...(current.pendingObservations ?? []).filter(
                  (item) => item.runId !== runId,
                ),
                observation,
              ],
            }
          : {}),
        messages: [
          ...current.messages,
          ...additionalReports,
          ...(message && !messageIds.has(message.id) ? [message] : []),
        ],
        run: {
          ...stored.run,
          status,
          ...(message ? { endMessageId: message.id } : {}),
          updatedAt: now,
          ...(message
            ? {
                content: message.content,
                thinking: message.thinking,
                metrics: message.metrics,
              }
            : {}),
          ...(error ? { error } : {}),
        },
        updatedAt: now,
      });
      this.queueClaims.delete(id);
    });
  }

  async pendingObservationIntents(): Promise<
    (import("@yomni/contracts").PendingRunObservation & {
      sessionId: SessionId;
      projectId?: string;
    })[]
  > {
    const result: (import("@yomni/contracts").PendingRunObservation & {
      sessionId: SessionId;
      projectId?: string;
    })[] = [];
    for (const { record, state } of await this.listRecordsAndRuns()) {
      for (const intent of state?.pendingObservations ?? [])
        result.push({
          ...intent,
          sessionId: record.id as SessionId,
          ...(record.projectId ? { projectId: record.projectId } : {}),
        });
    }
    return result;
  }

  acknowledgeObservation(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.persisted(id);
      if (
        !current ||
        current.projectId !== projectId ||
        !current.pendingObservations?.some((item) => item.runId === runId)
      )
        return;
      await this.writeRun({
        ...current,
        pendingObservations: current.pendingObservations.filter(
          (item) => item.runId !== runId,
        ),
      });
    });
  }

  applyRunTitle(
    id: SessionId,
    firstMessageId: string,
    title: string,
    source: "agent" | "generated",
  ): Promise<boolean> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (
        !current || current.deletedAt || current.scheduledSource || current.delegationSource ||
        current.delegateExecution || current.branchedFrom || current.sideConversation ||
        !firstMessageId || current.messages[0]?.id !== firstMessageId ||
        (source !== "agent" && source !== "generated") ||
        (current.titleOrigin !== "first-message" &&
          !(current.titleOrigin === "generated" && source === "agent")) ||
        typeof title !== "string" || !title.trim() || title.length > 120
      ) return false;
      await this.writeRecord({ ...current, title: title.trim(), titleOrigin: source }, "unchanged");
      return true;
    });
  }

  update(id: SessionId, patch: ConversationPatch): Promise<Conversation> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current)
        throw new HostError("NOT_FOUND", "session-update", "对话不存在", false);
      const title = patch.title?.trim();
      if (title !== undefined && !title)
        throw new HostError(
          "INVALID_STATE",
          "session-update",
          "对话名称应为 1–120 个字符",
          false,
        );
      const { goalAction, ...fields } = patch;
      let goal = current.goal;
      if (goalAction === "clear") goal = undefined;
      else if (goalAction) {
        if (!goal)
          throw new HostError(
            "INVALID_STATE",
            "session-goal",
            "No goal in this conversation",
            false,
          );
        if (
          goalAction === "resume" &&
          goal.status !== "paused" &&
          goal.status !== "budget-limited"
        )
          throw new HostError(
            "INVALID_STATE",
            "session-goal",
            "Goal is not paused",
            false,
          );
        goal = {
          ...goal,
          status:
            goalAction === "resume"
              ? ("active" as const)
              : goalAction === "pause"
                ? ("paused" as const)
                : ("complete" as const),
          ...(goalAction === "resume" ? { cycleIterations: 0 } : {}),
          ...(goalAction === "complete"
            ? { completedAt: new Date().toISOString() }
            : {}),
        };
      }
      const { goal: _oldGoal, ...rest } = current;
      const value = {
        ...rest,
        ...fields,
        title: title ?? current.title,
        ...(title !== undefined ? { titleOrigin: "manual" as const } : {}),
        ...(goal ? { goal } : {}),
      };
      await this.writeRecord(value, "unchanged");
      if (goalAction) await this.writeRun(value);
      return value;
    });
  }

  settleGoal(
    id: SessionId,
    projectId: string | undefined,
    runId: RunId,
    complete: boolean,
    maxIterations = 8,
  ): Promise<Conversation["goal"]> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (
        !current ||
        current.projectId !== projectId ||
        !current.goal ||
        current.goal.status !== "active" ||
        current.goal.lastRunId === runId
      )
        return current?.goal;
      const iterations = current.goal.iterations + 1;
      const cycleIterations =
        (current.goal.cycleIterations ?? current.goal.iterations) + 1;
      const goal: NonNullable<Conversation["goal"]> = {
        ...current.goal,
        iterations,
        cycleIterations,
        lastRunId: runId,
        status: complete
          ? "complete"
          : cycleIterations >= maxIterations
            ? "budget-limited"
            : "active",
        ...(complete
          ? {
              completedAt: new Date().toISOString(),
              ...(current.run?.endMessageId
                ? { endMessageId: current.run.endMessageId }
                : {}),
            }
          : {}),
      };
      await this.writeRun({ ...current, goal });
      return goal;
    });
  }

  setScheduledSource(
    id: SessionId,
    source: NonNullable<Conversation["scheduledSource"]>,
  ): Promise<void> {
    source = structuredClone(source);
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.deletedAt)
        throw new Error("Scheduled conversation unavailable");
      if (
        source.conversationMode !== undefined &&
        source.conversationMode !== "native"
      )
        throw new Error("Invalid task conversation mode");
      if (
        source.presentation !== undefined &&
        !isTaskSourcePresentation(source.presentation)
      )
        throw new Error("Invalid task conversation presentation");
      if (
        current.scheduledSource &&
        (current.scheduledSource.owner !== source.owner ||
          current.scheduledSource.taskId !== source.taskId ||
          current.scheduledSource.workbenchId !== source.workbenchId ||
          current.scheduledSource.originSessionId !== source.originSessionId ||
          current.scheduledSource.projectId !== source.projectId ||
          current.scheduledSource.baseCommit !== source.baseCommit ||
          current.scheduledSource.presentation?.label !==
            source.presentation?.label ||
          current.scheduledSource.presentation?.icon !==
            source.presentation?.icon ||
          current.scheduledSource.presentation?.panel?.id !==
            source.presentation?.panel?.id ||
          current.scheduledSource.presentation?.panel?.resource !==
            source.presentation?.panel?.resource ||
          current.scheduledSource.workspace?.path !== source.workspace?.path ||
          current.scheduledSource.workspace?.kind !== source.workspace?.kind)
      )
        throw new Error("Conversation belongs to another scheduled task");
      if (
        current.scheduledSource?.workspace?.released !==
        source.workspace?.released
      ) {
        if (!current.scheduledSource?.workspace || !source.workspace)
          throw new Error(
            "Task workspace state cannot change without its saved identity",
          );
        const busy =
          !!current.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            current.run.status,
          );
        if (busy)
          throw new Error(
            "Stop the current run before changing the task workspace state",
          );
      }
      if (
        current.scheduledSource &&
        current.scheduledSource.conversationMode !== source.conversationMode
      ) {
        if (
          current.scheduledSource.conversationMode !== undefined ||
          source.conversationMode !== "native"
        )
          throw new Error(
            "Conversation belongs to another scheduled task presentation mode",
          );
        const busy =
          !!current.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            current.run.status,
          );
        if (busy)
          throw new Error(
            "Stop the current run before upgrading the task conversation mode",
          );
      }
      if (
        !current.scheduledSource &&
        (current.messages.length ||
          current.run ||
          current.delegationSource ||
          current.delegateExecution)
      )
        throw new Error(
          "Only a fresh conversation may be assigned to a scheduled task",
        );
      await this.writeRecord({ ...current, scheduledSource: source }, "unchanged");
    });
  }

  setScheduledRoleExecution(
    id: SessionId,
    projectId: string | undefined,
    owner: string,
    authorizationProjectId: string | undefined,
    execution: NonNullable<Conversation["delegateExecution"]>,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (
        !current ||
        current.archived ||
        current.projectId !== projectId ||
        current.scheduledSource?.owner !== owner ||
        current.scheduledSource.projectId !== authorizationProjectId
      )
        throw new Error(
          "Scheduled conversation is not owned by this plugin and scope",
        );
      if (
        current.run ||
        current.messages.length ||
        current.pendingInputs?.length ||
        current.delegationSource ||
        current.delegateExecution
      )
        throw new Error(
          "Role execution requires a fresh task-owned conversation",
        );
      await this.writeRecord(
        { ...current, delegateExecution: structuredClone(execution) },
        "unchanged",
      );
    });
  }

  delete(
    id: SessionId,
    cleanup?: {
      readonly owners: readonly string[];
      readonly forgetDerivedData: boolean;
    },
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = (await this.persisted(id)) ?? this.drafts.get(id);
      if (!current) return;
      if (!current.sideConversation)
        for (const record of await this.ports.records.list({ projectId: current.projectId ?? null })) {
          if (recordSideConversation(record)?.parentSessionId === id)
            await this.delete(record.id as SessionId, cleanup);
        }
      const recordBefore = await this.ports.records.get({
        id,
        includeDeleted: true,
      });
      await this.attachments.change(
        id,
        [
          ...(recordBefore?.attachmentRefs ?? []),
          ...messageAttachmentIds([
            ...(current.pendingInputs ?? []),
            ...(current.toolExecution
              ? [
                  current.toolExecution.assistant,
                  ...current.toolExecution.results,
                ]
              : []),
          ]),
        ],
        [],
        async () => {
          await this.ports.cleanup.prepare({
            sessionId: id,
            ...(current.projectId
              ? {
                  ...(current.projectId !== undefined
                    ? { projectId: current.projectId }
                    : {}),
                }
              : {}),
            owners: [
              ...new Set([
                ...(cleanup?.owners ?? []),
                ...(current.pendingPluginCleanup?.owners ?? []),
                ...(this.ports.cleanupOwners?.() ?? []),
              ]),
            ],
            forgetDerivedData:
              cleanup?.forgetDerivedData ??
              current.pendingPluginCleanup?.forgetDerivedData ??
              false,
          });
          let record = await this.ports.records.get({
            id,
            includeDeleted: true,
          });
          if (!record)
            record = await this.ports.records.create({
              id,
              ...(current.projectId
                ? {
                    ...(current.projectId !== undefined
                      ? { projectId: current.projectId }
                      : {}),
                  }
                : {}),
            });
          await this.ports.records.remove({
            id,
            expectedRevision: record.revision,
          });
          await this.ports.runs.erase(id);
          await this.ports.cleanup.complete(id);
          await this.ports.cleanup.completeHistory(id);
          this.queueClaims.delete(id);
          this.drafts.remove(id);
          this.changed({ ...current, deletedAt: new Date().toISOString() });
        },
      );
    }).finally(() => this.cleanupChanged(id));
  }

  async pendingPluginCleanups(): Promise<
    readonly import("@yomni/contracts/conversation-workflow").ConversationWorkflowDeleted[]
  > {
    const pending: import("@yomni/contracts/conversation-workflow").ConversationWorkflowDeleted[] =
      [];
    for (const { completed, ...item } of await this.ports.cleanup.list()) {
      if (!item.owners.length) continue;
      if (
        completed ||
        (
          await this.ports.records.get({
            id: item.sessionId,
            includeDeleted: true,
          })
        )?.deletedAt
      )
        pending.push(item);
    }
    return pending;
  }

  acknowledgePluginCleanup(id: SessionId, owner: string): Promise<void> {
    return this.ports.cleanup
      .acknowledge(id, owner)
      .then(() => this.cleanupChanged(id));
  }

  async create(
    projectId: string | undefined,
    options?: { hidden?: boolean; launchAgentId?: string },
  ): Promise<Conversation> {
    const agentId = options?.launchAgentId;
    let launchApproval: Conversation["launchApproval"];
    if (agentId !== undefined) {
      if (typeof agentId !== "string" || !agentId.trim() || agentId.length > 200)
        throw new Error("Choose an available chat agent and try again.");
      if (!this.ports.resolveLaunchApproval)
        throw new Error("Enable an agent launch provider and try again.");
      launchApproval = await this.ports.resolveLaunchApproval(
        agentId.trim(),
        projectId,
      );
    }
    const now = new Date().toISOString();
    const conversation: Conversation = {
      ...(projectId !== undefined ? { projectId } : {}),
      id: randomUUID() as SessionId,
      title: "新对话",
      createdAt: now,
      updatedAt: now,
      ...(launchApproval ? { launchApproval } : {}),
      ...(options?.hidden ? { hidden: true } : {}),
      messages: [],
    };
    // A new conversation is only a draft. Its first user message is the commit point.
    this.drafts.add(conversation);
    return conversation;
  }

  /** Commit child identity before starting its first run; no parent history is copied. */
  async createDelegate(
    projectId: string | undefined,
    source: NonNullable<Conversation["delegationSource"]>,
    execution: NonNullable<Conversation["delegateExecution"]>,
  ): Promise<Conversation> {
    const now = new Date().toISOString();
    const parent = await this.get(source.parentSessionId);
    const child: Conversation = {
      id: randomUUID() as SessionId,
      ...(projectId !== undefined ? { projectId } : {}),
      title: source.agentName.slice(0, 120),
      createdAt: now,
      updatedAt: now,
      messages: [],
      delegationSource: source,
      delegateExecution: execution,
      ...(parent?.workspaceBinding
        ? { workspaceBinding: { ...parent.workspaceBinding } }
        : {}),
      ...(parent?.hidden ? { hidden: true } : {}),
    };
    await this.writeRecord(child);
    this.emitCreated(child);
    return child;
  }

  /** Discard only unsaved new conversations after their project has been removed. */
  async discardDrafts(projectId: string | undefined): Promise<void> {
    this.drafts.discardProject(projectId);
  }

  appendMessage(
    id: SessionId,
    message: ChatMessage,
    projectId?: string,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const stored = await this.persisted(id);
      if (stored && projectId !== undefined && stored.projectId !== projectId)
        throw new Error("对话不属于该项目");

      if (stored?.deletedAt) {
        if (message.role === "user") throw new Error("对话已删除");
        return stored; // Discard a late model result without reviving the tombstone.
      }
      if (!stored && (message.role !== "user" || !message.content.trim()))
        throw new Error("对话不存在或首条消息为空");
      const current: Conversation = stored ??
        this.drafts.get(id) ?? {
          ...(projectId
            ? { ...(projectId !== undefined ? { projectId } : {}) }
            : {}),
          id,
          title: "新对话",
          createdAt: message.createdAt,
          updatedAt: message.createdAt,
          messages: [],
        };
      if (projectId !== undefined && current.projectId !== projectId)
        throw new Error("对话不属于该项目");
      const conversation: Conversation = {
        ...current,
        ...firstMessageTitle(current, message),
        updatedAt: message.createdAt,
        messages: [...current.messages, message],
      };
      await this.writeRecord(conversation, { append: [message] });
      if (!stored) this.emitCreated(conversation);
      this.drafts.remove(id);
      return conversation;
    });
  }

  /** Commit one user-invoked composer result, including a still-unsent draft. */
  appendUiMessage(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
  ): Promise<Conversation> {
    if (message.role !== "assistant" || !message.content.trim())
      throw new Error("Invalid UI message");
    return this.serialize(id, async () => {
      const current = (await this.persisted(id)) ?? this.drafts.get(id);
      if (!current || current.deletedAt || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      if (
        current.run &&
        !["completed", "cancelled", "failed", "interrupted"].includes(
          current.run.status,
        )
      )
        throw new Error("Conversation is still running");
      const next = {
        ...current,
        updatedAt: message.createdAt,
        messages: [...current.messages, message],
      };
      await this.writeRecord(next, { append: [message] });
      this.drafts.remove(id);
      return next;
    });
  }

  appendToolTurn(
    id: SessionId,
    messages: readonly ChatMessage[],
  ): Promise<void> {
    return this.serialize(id, async () => {
      await this.recoverPrepared(id);
      const current = await this.get(id);
      if (!current) return;
      const next = commitToolExecution(current, messages);
      if (
        next === current &&
        messages.every((message) =>
          current.messages.some((existing) => existing.id === message.id),
        )
      )
        return;
      await this.commitRunOutput({
        ...next,
        messages: [
          ...current.messages,
          ...messages.filter(
            (message) =>
              !current.messages.some((existing) => existing.id === message.id),
          ),
        ],
        pendingInputs: (current.pendingInputs ?? []).filter(
          (item) => !messages.some((message) => message.id === item.id),
        ),
        updatedAt: new Date().toISOString(),
        ...(current.run && !next.toolExecution
          ? {
              run: {
                ...current.run,
                content: "",
                thinking: "",
                phase: "model",
                updatedAt: new Date().toISOString(),
              },
            }
          : {}),
      });
      for (const message of messages)
        this.queueClaims.get(id)?.delete(message.id);
    });
  }

  queueInput(
    id: SessionId,
    projectId: string | undefined,
    message: ChatMessage,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      const existing = [...(current.pendingInputs ?? []), ...current.messages].find(
        (item) => item.id === message.id,
      );
      if (existing) {
        if (existing.role !== message.role || existing.content !== message.content)
          throw new Error("Queued message identity conflicts with an existing message");
        return;
      }
      const before = messageAttachmentIds(current.pendingInputs ?? []);
      await this.attachments.change(
        id,
        before,
        [...before, ...messageAttachmentIds([message])],
        () => this.ports.runs.queue.enqueue(id, message),
      );
    });
  }

  saveToolExecution(
    id: SessionId,
    runId: RunId,
    update: ToolExecutionUpdate,
  ): Promise<void> {
    return this.serialize(id, async () => {
      await this.recoverPrepared(id);
      const current = await this.get(id);
      if (!current) throw new Error("对话已删除，不能继续执行工具");
      const value = updateToolExecution(current, runId, update);
      await this.writeRun({
        ...value,
        ...(value.run
          ? {
              run: {
                ...value.run,
                content: "",
                thinking: "",
                phase: "tool",
                updatedAt: new Date().toISOString(),
              },
            }
          : {}),
      });
    });
  }

  recoverToolExecution(
    id: SessionId,
    projectId: string | undefined,
  ): Promise<void> {
    return this.serialize(id, async () => {
      await this.recoverPrepared(id);
      const current = await this.get(id);
      if (!current) return;
      if (current.projectId !== projectId) throw new Error("对话不属于该项目");
      if (current.toolExecution)
        await this.restoreRunOutput(recoverToolExecution(current));
    });
  }

  readPendingInputs(
    id: SessionId,
    claim = true,
    limit?: number,
    mode: "all" | "steer" = "all",
  ): Promise<import("@yomni/contracts/run-state").RunQueueRead> {
    return this.serialize(id, async () => {
      const result = await this.ports.runs.queue.read(id, {
        claim,
        closeIfEmpty:
          claim &&
          mode === "all" &&
          (limit === undefined || !Number.isFinite(limit)),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        mode,
      });
      if (result.claimId)
        this.rememberClaim(id, result.claimId, result.messages);
      return result;
    });
  }

  releaseQueuedInput(id: SessionId, messageId: string): Promise<void> {
    return this.serialize(id, async () => {
      const claimId = this.queueClaims.get(id)?.get(messageId);
      if (claimId) await this.ports.runs.queue.release(id, claimId, messageId);
      this.queueClaims.get(id)?.delete(messageId);
    });
  }

  saveContextCheckpoint(
    id: SessionId,
    checkpoint: ContextCheckpoint,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current) return;
      const boundary = current.messages.findIndex(
        (message) => message.id === checkpoint.throughMessageId,
      );
      if (boundary < 0 || current.messages[boundary + 1]?.role === "tool")
        throw new Error("Invalid context checkpoint boundary");
      await this.writeRun({ ...current, contextCheckpoint: checkpoint });
    });
  }

  private serialize<T>(id: SessionId, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, settled);
    void settled.finally(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return result;
  }
}

function runAttachmentIds(data: RunSessionData | undefined): string[] {
  if (!data) return [];
  return messageAttachmentIds([
    ...data.pendingInputs,
    ...(data.queuedStart ? [data.queuedStart.message] : []),
    ...(data.toolExecution
      ? [data.toolExecution.assistant, ...data.toolExecution.results]
      : []),
  ]);
}

function displayMessage(message: ChatMessage): ChatMessage {
  return message.role === "tool"
    ? { ...message, ...toolOutputPreview(message.content) }
    : message;
}

function summary(value: Omit<Conversation, "messages">): ConversationSummary {
  const agent = latestConversationAgent(value);
  const run = value.run
    ? (({ content: _content, thinking: _thinking, ...status }) => status)(
        value.run,
      )
    : undefined;
  return {
    id: value.id,
    title: value.title,
    updatedAt: value.updatedAt,
    ...(agent ? { agent } : {}),
    ...(value.projectId
      ? {
          ...(value.projectId !== undefined
            ? { projectId: value.projectId }
            : {}),
        }
      : {}),
    ...(value.workspaceBinding
      ? { workspaceBinding: value.workspaceBinding }
      : {}),
    ...(value.goal ? { goal: value.goal } : {}),
    ...(run ? { run } : {}),
    ...(value.delegationSource
      ? { delegationSource: value.delegationSource }
      : {}),
    ...(value.sideConversation ? { sideConversation: value.sideConversation } : {}),
    ...(value.pinned !== undefined ? { pinned: value.pinned } : {}),
    ...(value.workMode ? { workMode: value.workMode } : {}),
    ...(value.pinScope ? { pinScope: value.pinScope } : {}),
    ...(value.archived !== undefined ? { archived: value.archived } : {}),
    ...(value.hidden !== undefined ? { hidden: value.hidden } : {}),
  };
}
