import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { editedMessageContent } from "../../shared/edited-message-content";
import { displayMessageContent } from "../../shared/conversation-identity";
import {
  deletionHistory,
  messageHistoryRevision,
  planMessageDeletion,
} from "./message-deletion";
import { conversationTombstone } from "./conversation-tombstone";
import { archiveInterruptedOutput } from "./interrupted-output";
import { HostError } from "../infrastructure/host-error";
import { SessionQueueClaims } from "./session-queue-claims";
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
  Conversation,
  ConversationPatch,
  ConversationSummary,
  ConversationCatalogEvent,
  RunLifecycle,
  RunLifecycleStatus,
  RunSnapshot,
  SessionId,
  RunId,
} from "@anypal/contracts";

export interface ConversationRepository {
  saveRunDraft?(
    id: SessionId,
    runId: RunId,
    draft: Pick<RunLifecycle, "content" | "thinking" | "metrics">,
  ): Promise<void>;
  rebuildIndex?(): Promise<void>;
  list(): Promise<readonly ConversationSummary[]>;
  get(id: SessionId): Promise<Conversation | null>;
  save(conversation: Conversation): Promise<void>;
}

export type UnstartedRunReconciliation =
  | "absent"
  | "reconciled"
  | "terminal"
  | "deleted"
  | "conflict";

export class ConversationService {
  private workspaceResourcePath?: (
    projectId: string,
    resourceId: string,
    savedPath: string,
  ) => Promise<string>;

  setWorkspaceResourceResolver(
    resolve: (
      projectId: string,
      resourceId: string,
      savedPath: string,
    ) => Promise<string>,
  ): void {
    this.workspaceResourcePath = resolve;
  }

  resolveWorkspaceResource(
    projectId: string,
    resourceId: string,
    savedPath: string,
  ): Promise<string> {
    if (!this.workspaceResourcePath)
      throw new Error("Workspace resource resolver unavailable");
    return this.workspaceResourcePath(projectId, resourceId, savedPath);
  }
  private readonly changedListeners = new Set<
    (change: ConversationCatalogEvent) => void
  >();

  /** Durable changes from any caller, including runs and background work. */
  onChanged(listener: (change: ConversationCatalogEvent) => void): () => void {
    this.changedListeners.add(listener);
    return () => this.changedListeners.delete(listener);
  }

  private async save(conversation: Conversation): Promise<void> {
    await this.repository.save(conversation);
    for (const listener of this.changedListeners) {
      try {
        listener({
          sessionId: conversation.id,
          projectId: conversation.projectId,
          deleted: !!conversation.deletedAt,
        });
      } catch (error) {
        console.warn("Conversation change observer failed", error);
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

  private readonly claimedInputs = new SessionQueueClaims();

  claimQueuedInput(
    id: SessionId,
    projectId: string,
    messageId: string,
  ): Promise<ChatMessage> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      const message = current.pendingInputs?.find(
        (item) => item.id === messageId,
      );
      if (!message) throw new Error("Queued input already consumed");
      if (!this.claimedInputs.claim(id, messageId))
        throw new Error("Queued input is being processed");
      return message;
    });
  }

  markQueuedInputFailed(
    id: SessionId,
    projectId: string,
    messageId: string,
    error: string,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId)
        throw new Error("Conversation unavailable");
      if (!current.pendingInputs?.some((item) => item.id === messageId)) return;
      await this.save({
        ...current,
        pendingInputs: current.pendingInputs.map((item) =>
          item.id === messageId
            ? {
                ...item,
                queueFailure: {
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
    projectId: string,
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
      if (
        current.run &&
        ["starting", "running", "pause-requested", "paused"].includes(
          current.run.status,
        )
      )
        throw new HostError(
          "INVALID_STATE",
          "session-queue",
          "Stop the current run before clearing the queue",
          false,
        );
      const inputs = current.pendingInputs ?? [];
      if (
        inputs.length !== expectedIds.length ||
        inputs.some((item, index) => item.id !== expectedIds[index])
      )
        throw new HostError(
          "CONFLICT",
          "session-queue",
          "Queue changed; review it before clearing",
          true,
        );
      if (
        expectedContents &&
        (expectedContents.length !== inputs.length ||
          inputs.some(
            (item, index) => item.content !== expectedContents[index],
          ))
      )
        throw new HostError(
          "CONFLICT",
          "session-queue",
          "Queue changed; review it before clearing",
          true,
        );
      if (inputs.some((item) => this.claimedInputs.has(id, item.id)))
        throw new HostError(
          "CONFLICT",
          "session-queue",
          "Queued input is being processed",
          true,
        );
      await this.save({ ...current, pendingInputs: [] });
    });
  }

  changeQueuedInput(
    id: SessionId,
    projectId: string,
    messageId: string,
    change: {
      content?: string;
      remove?: boolean;
      move?: "up" | "down";
      steer?: true;
    },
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
      const inputs = [...(current.pendingInputs ?? [])];
      const index = inputs.findIndex((item) => item.id === messageId);
      if (index < 0)
        throw new HostError(
          "NOT_FOUND",
          "session-queue",
          "Queued input already consumed",
          false,
        );
      if (this.claimedInputs.has(id, messageId))
        throw new HostError(
          "CONFLICT",
          "session-queue",
          "Queued input is being processed",
          true,
        );
      if (change.steer)
        inputs[index] = { ...inputs[index]!, queueTiming: "steer" };
      else if (change.remove) inputs.splice(index, 1);
      else if (change.move) {
        const target = index + (change.move === "up" ? -1 : 1);
        if (target < 0 || target >= inputs.length) return;
        if (this.claimedInputs.has(id, inputs[target]!.id))
          throw new HostError(
            "CONFLICT",
            "session-queue",
            "Queued input is being processed",
            true,
          );
        [inputs[index], inputs[target]] = [inputs[target]!, inputs[index]!];
      } else if (change.content !== undefined) {
        if (
          change.content.length > 100000 ||
          (!change.content.trim() && !inputs[index]!.attachments?.length)
        )
          throw new HostError(
            "INVALID_STATE",
            "session-queue",
            "Invalid queued content",
            false,
          );
        inputs[index] = { ...inputs[index]!, content: change.content };
      }
      await this.save({ ...current, pendingInputs: inputs });
    });
  }
  private readonly drafts = new SessionDraftStore();
  private readonly queues = new Map<SessionId, Promise<void>>();

  constructor(private readonly repository: ConversationRepository) {}

  previewMessageDeletion(id: SessionId, projectId: string, messageId: string) {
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
    projectId: string,
    messageId: string,
    revision: string,
  ): Promise<void> {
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
        this.claimedInputs.hasAny(id)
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
      const {
        contextCheckpoint: _checkpoint,
        run: _run,
        ...retained
      } = current;
      await this.save({
        ...retained,
        messages: current.messages.filter(
          (message) => !removed.has(message.id),
        ),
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

  setBookmark(
    id: SessionId,
    projectId: string,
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
      await this.save({
        ...current,
        bookmarkedMessageIds: [...ids],
      });
    });
  }

  fork(
    id: SessionId,
    projectId: string,
    throughMessageId: string,
    cloneAttachment: (
      id: string,
    ) => Promise<import("@anypal/contracts").Attachment>,
    removeAttachments: (ids: readonly string[]) => Promise<void>,
    editContent?: string,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const source = await this.get(id);
      if (!source || source.projectId !== projectId)
        throw new Error("Conversation unavailable");
      const index = source.messages.findIndex(
        (message) => message.id === throughMessageId,
      );
      if (index < 0) throw new Error("Message unavailable");
      const selected = source.messages[index]!;
      if (
        editContent !== undefined &&
        (selected.role !== "user" ||
          editContent.length > 100000 ||
          (!editContent.trim() && !selected.attachments?.length))
      )
        throw new Error("Invalid edited user message");
      const prefix = source.messages.slice(0, index + 1);
      const pendingTools = new Set<string>();
      for (const message of prefix) {
        for (const call of message.toolCalls ?? []) pendingTools.add(call.id);
        if (message.role === "tool" && message.toolCallId)
          pendingTools.delete(message.toolCallId);
      }
      if (pendingTools.size)
        throw new Error("Cannot branch inside an unfinished tool round");
      const editedContent =
        editContent !== undefined
          ? editedMessageContent(selected, editContent)
          : undefined;
      const copies = new Map<string, import("@anypal/contracts").Attachment>();
      const branchId = randomUUID() as SessionId;
      try {
        const messages: ChatMessage[] = [];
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
          messages.push({
            ...content,
            id: randomUUID(),
            ...(attachments.length ? { attachments } : {}),
          });
        }
        const now = new Date().toISOString();
        const edited = editedContent
          ? { ...messages.pop()!, ...editedContent, createdAt: now }
          : undefined;
        const branch: Conversation = {
          id: branchId,
          projectId,
          ...(source.assistant?.kind === "chat"
            ? { assistant: { id: source.assistant.id, kind: "chat" as const } }
            : {}),
          title: source.title,
          branchedFrom: {
            sessionId: id,
            messageId: throughMessageId,
            inheritedMessageCount: messages.length,
            inheritedMessageIds: messages.map((message) => message.id),
          },
          createdAt: now,
          updatedAt: now,
          messages,
          ...(source.executionBinding
            ? { executionBinding: structuredClone(source.executionBinding) }
            : {}),
          ...(source.delegateExecution &&
          !source.delegationSource &&
          source.scheduledSource?.conversationMode === "native"
            ? {
                delegateExecution: source.delegateExecution,
                scheduledSource: source.scheduledSource,
              }
            : {}),
          ...(edited ? { pendingInputs: [edited] } : {}),
        };
        await this.save(branch);
        this.emitCreated(branch);
        return branch;
      } catch (error) {
        // A repository can throw after replacing the authoritative JSON but
        // before updating its index. Never delete a possibly committed copy.
        try {
          if (!(await this.repository.get(branchId)))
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

  async list(projectId: string): Promise<readonly ConversationSummary[]> {
    return (await this.repository.list()).filter(
      (item) => !item.deletedAt && item.projectId === projectId,
    );
  }

  async listAssistants(
    assistantId: string,
  ): Promise<readonly ConversationSummary[]> {
    return (await this.repository.list()).filter(
      (item) => !item.deletedAt && item.assistant?.id === assistantId,
    );
  }

  /** Removing a project releases assistant context, never the assistant's history. */
  async detachAssistantProject(projectId: string): Promise<void> {
    if (projectId === "independent") return;
    for (const summary of await this.repository.list()) {
      if (
        summary.deletedAt ||
        !summary.assistant ||
        summary.projectId !== projectId
      )
        continue;
      await this.serialize(summary.id, async () => {
        const current = await this.repository.get(summary.id);
        if (
          !current ||
          current.deletedAt ||
          !current.assistant ||
          current.projectId !== projectId
        )
          return;
        // A live run keeps its captured route until its terminal checkpoint commits.
        if (
          current.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            current.run.status,
          )
        )
          return;
        const { workspaceBinding: _binding, ...retained } = current;
        await this.save({ ...retained, projectId: "independent" });
      });
    }
  }

  /** Assistant ownership is explicit; projectId remains the compatible workspace route. */
  async createAssistant(
    projectId: string,
    assistant: NonNullable<ConversationSummary["assistant"]>,
    title: string,
    workspaceBinding?: NonNullable<ConversationSummary["workspaceBinding"]>,
  ): Promise<Conversation> {
    const now = new Date().toISOString();
    const conversation: Conversation = {
      id: randomUUID() as SessionId,
      projectId,
      assistant: { ...assistant },
      ...(workspaceBinding
        ? { workspaceBinding: { ...workspaceBinding } }
        : {}),
      title,
      createdAt: now,
      updatedAt: now,
      messages: [],
      ...(assistant.kind === "task" ? { hidden: true } : {}),
    };
    await this.save(conversation);
    this.emitCreated(conversation);
    return conversation;
  }

  /** Receipt identity survives a crash between transcript and delivery journal writes. */
  appendAssistantResult(
    id: SessionId,
    messageId: string,
    content: string,
  ): Promise<boolean> {
    return this.serialize(id, async () => {
      const current = await this.repository.get(id);
      if (!current || current.deletedAt || current.assistant?.kind !== "chat")
        return false;
      if (current.messages.some((message) => message.id === messageId))
        return true;
      if (
        current.run &&
        ["starting", "running", "pause-requested", "paused"].includes(
          current.run.status,
        )
      )
        return false;
      const now = new Date().toISOString();
      await this.save({
        ...current,
        updatedAt: now,
        messages: [
          ...current.messages,
          {
            id: messageId,
            role: "assistant",
            content,
            createdAt: now,
          },
        ],
      });
      return true;
    });
  }

  async get(id: SessionId): Promise<Conversation | null> {
    const value = (await this.repository.get(id)) ?? this.drafts.get(id);
    return value?.deletedAt ? null : (value ?? null);
  }
  /** Children share the parent's session-owned workspace as well as its project scope. */
  async workspaceSession(id: string, projectId: string): Promise<string> {
    const conversation = await this.get(id as SessionId);
    if (conversation && conversation.projectId !== projectId)
      throw new Error("Conversation belongs to another project");
    if (!conversation?.delegationSource) return id;
    const parent = await this.get(
      conversation.delegationSource.parentSessionId,
    );
    if (!parent || parent.projectId !== projectId)
      throw new Error("Parent workspace is unavailable");
    return parent.id;
  }

  async scheduledWorkspace(
    id: string,
    projectId: string,
  ): Promise<import("@anypal/contracts").ScheduledTaskWorkspace | undefined> {
    const conversation = await this.get(id as SessionId);
    if (conversation && conversation.projectId !== projectId)
      throw new Error("Conversation belongs to another project");
    return conversation?.scheduledSource?.workspace;
  }

  setWorkspaceBinding(
    id: SessionId,
    projectId: string,
    binding?: NonNullable<Conversation["workspaceBinding"]>,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const stored = await this.repository.get(id);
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
      if (stored) await this.save(next);
      else this.drafts.add(next);
      return next;
    });
  }

  async workspaceUsers(
    projectId: string,
    resourceId: string,
  ): Promise<readonly ConversationSummary[]> {
    const persisted = (await this.repository.list()).filter(
      (item) =>
        !item.deletedAt &&
        item.projectId === projectId &&
        item.workspaceBinding?.resourceId === resourceId,
    );
    const drafts = this.drafts
      .forProject(projectId)
      .filter((item) => item.workspaceBinding?.resourceId === resourceId);
    return [...persisted, ...drafts];
  }

  async workspaceUsersByPath(
    projectId: string,
    path: string,
  ): Promise<readonly ConversationSummary[]> {
    const samePath = (value?: string) =>
      value !== undefined &&
      (process.platform === "win32"
        ? resolve(value).toLowerCase() === resolve(path).toLowerCase()
        : resolve(value) === resolve(path));
    const persisted = (await this.repository.list()).filter(
      (item) =>
        !item.deletedAt &&
        item.projectId === projectId &&
        samePath(item.workspaceBinding?.path),
    );
    const drafts = this.drafts
      .forProject(projectId)
      .filter((item) => samePath(item.workspaceBinding?.path));
    return [...persisted, ...drafts];
  }

  stageSetup(
    id: SessionId,
    projectId: string,
    message: ChatMessage,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const stored = (await this.repository.get(id)) ?? this.drafts.get(id);
      if (
        !stored ||
        stored.deletedAt ||
        stored.projectId !== projectId ||
        stored.messages.length
      )
        throw new Error("对话已改变，请重新创建对话后发送");
      const next: Conversation = {
        ...stored,
        title:
          displayMessageContent(message).trim().slice(0, 32) || stored.title,
        messages: [message],
        updatedAt: message.createdAt,
      };
      await this.save(next);
      this.emitCreated(next);
      this.drafts.remove(id);
    });
  }

  updateSetupActivity(
    id: SessionId,
    projectId: string,
    messageId: string,
    update: (
      activity: NonNullable<ChatMessage["setupActivity"]>,
    ) => NonNullable<ChatMessage["setupActivity"]>,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.repository.get(id);
      if (!current || current.deletedAt || current.projectId !== projectId)
        return;
      const index = current.messages.findIndex(
        (item) => item.id === messageId && item.setupActivity,
      );
      if (index < 0) return;
      const messages = [...current.messages];
      const message = messages[index]!;
      messages[index] = {
        ...message,
        setupActivity: update(message.setupActivity!),
      };
      await this.save({
        ...current,
        messages,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  async listRuns(): Promise<readonly RunSnapshot[]> {
    return (await this.repository.list()).flatMap((conversation) =>
      conversation.run && !conversation.deletedAt
        ? [
            {
              ...conversation.run,
              projectId: conversation.projectId,
              sessionId: conversation.id,
            },
          ]
        : [],
    );
  }

  async interruptActiveRuns(): Promise<void> {
    await this.repository.rebuildIndex?.();
    const active = new Set<RunLifecycleStatus>([
      "starting",
      "running",
      "pause-requested",
      "paused",
    ]);
    const summaries = await this.repository.list();
    for (const summary of summaries) {
      await this.serialize(summary.id, async () => {
        let current = await this.repository.get(summary.id);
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
        if (current.run && active.has(current.run.status)) {
          const now = new Date().toISOString();
          await this.save({
            ...current,
            messages: archiveInterruptedOutput(current),
            run: {
              ...current.run,
              status: "interrupted",
              updatedAt: now,
              error:
                "应用退出后任务执行状态已中断；请先核查未确认的操作，再显式继续。",
            },
            updatedAt: now,
          });
          return;
        }
        // Conversation JSON is authoritative if the process stopped between
        // its atomic replacement and the following shared-index replacement.
        if (
          interruptedSetup ||
          (!this.repository.rebuildIndex &&
            JSON.stringify(summary.run) !== JSON.stringify(current.run))
        )
          await this.save(current);
      });
    }
  }

  beginRun(
    id: SessionId,
    projectId: string,
    message: ChatMessage,
    run: RunLifecycle,
    queuedMessageId?: string,
    expectedWorkspaceResourceId?: string | null,
    executionBinding?: import("@anypal/contracts").ConversationExecutionBinding,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const persisted = await this.repository.get(id);
      const stored = persisted ?? this.drafts.get(id);
      if (stored && stored.projectId !== projectId)
        throw new Error("对话不属于该项目");
      if (stored?.deletedAt) throw new Error("对话已删除");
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
        projectId,
        id,
        title: "新对话",
        createdAt: message.createdAt,
        updatedAt: message.createdAt,
        messages: [],
      };
      const value: Conversation = {
        ...current,
        ...(executionBinding
          ? {
              executionBinding:
                current.assistant?.kind === "chat"
                  ? structuredClone(executionBinding)
                  : (current.executionBinding ??
                    structuredClone(executionBinding)),
            }
          : {}),
        ...(message.executionMode === "goal" &&
        current.goal?.status !== "active"
          ? {
              goal: {
                objective: message.content.slice(0, 100000),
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
        title:
          current.delegationSource ||
          current.delegateExecution ||
          current.assistant?.kind === "task"
            ? current.title
            : current.messages.length
              ? current.title
              : displayMessageContent(message).trim().slice(0, 32) ||
                current.title,
        run,
        updatedAt: message.createdAt,
        messages: current.messages.some(
          (item) => item.id === message.id && item.setupActivity,
        )
          ? archiveInterruptedOutput(current)
          : [...archiveInterruptedOutput(current), message],
        pendingInputs: queuedMessageId
          ? (current.pendingInputs ?? []).filter(
              (item) => item.id !== queuedMessageId,
            )
          : (current.pendingInputs ?? []),
      };
      await this.save(value);
      if (!persisted) this.emitCreated(value);
      this.claimedInputs.clear(id);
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
      const current = await this.repository.get(id);
      if (!current || current.deletedAt) return;
      if (!current.run || current.run.runId !== runId)
        throw new Error("Run lifecycle checkpoint is unavailable");
      await this.save({
        ...current,
        run: { ...current.run, ...patch },
      });
    });
  }

  reconcileUnstartedRun(
    id: SessionId,
    projectId: string,
    runId: RunId,
  ): Promise<UnstartedRunReconciliation> {
    return this.serialize(id, async () => {
      const stored = await this.repository.get(id);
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
      const now = new Date().toISOString();
      await this.save({
        ...stored,
        run: {
          ...stored.run,
          status: "failed",
          updatedAt: now,
          error: "任务启动状态未完整保存；模型尚未执行。",
        },
        updatedAt: now,
      });
      return "reconciled";
    });
  }

  updateRunDraft(
    id: SessionId,
    runId: RunId,
    draft: Pick<RunLifecycle, "content" | "thinking" | "metrics">,
  ): Promise<void> {
    if (!this.repository.saveRunDraft) return this.updateRun(id, runId, draft);
    return this.serialize(id, () =>
      this.repository.saveRunDraft!(id, runId, draft),
    );
  }

  finishRun(
    id: SessionId,
    projectId: string,
    runId: RunId,
    status: "completed" | "cancelled" | "failed",
    message?: ChatMessage,
    error?: string,
    observation?: import("@anypal/contracts").PendingRunObservation,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const stored = await this.repository.get(id);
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
        // The conversation replacement may have succeeded before the shared index.
        // Re-saving the identical terminal record repairs that projection safely.
        await this.save(stored);
        return;
      }
      const current = stored.toolExecution
        ? recoverToolExecution(stored)
        : stored;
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
      await this.save({
        ...current,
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
        messages:
          message && !current.messages.some((item) => item.id === message.id)
            ? [...current.messages, message]
            : current.messages,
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
      this.claimedInputs.clear(id);
    });
  }

  async pendingObservationIntents(): Promise<
    (import("@anypal/contracts").PendingRunObservation & {
      sessionId: SessionId;
      projectId: string;
    })[]
  > {
    const result: (import("@anypal/contracts").PendingRunObservation & {
      sessionId: SessionId;
      projectId: string;
    })[] = [];
    for (const summary of await this.repository.list()) {
      if (summary.deletedAt) continue;
      const conversation = await this.repository.get(summary.id);
      if (!conversation || conversation.deletedAt) continue;
      for (const intent of conversation.pendingObservations ?? [])
        result.push({
          ...intent,
          sessionId: conversation.id,
          projectId: conversation.projectId,
        });
    }
    return result;
  }

  acknowledgeObservation(
    id: SessionId,
    projectId: string,
    runId: RunId,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.repository.get(id);
      if (
        !current ||
        current.projectId !== projectId ||
        !current.pendingObservations?.some((item) => item.runId === runId)
      )
        return;
      await this.save({
        ...current,
        pendingObservations: current.pendingObservations.filter(
          (item) => item.runId !== runId,
        ),
      });
    });
  }

  update(id: SessionId, patch: ConversationPatch): Promise<Conversation> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current)
        throw new HostError("NOT_FOUND", "session-update", "对话不存在", false);
      const title = patch.title?.trim();
      if (title !== undefined && (!title || title.length > 120))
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
        ...(goal ? { goal } : {}),
      };
      await this.save(value);
      return value;
    });
  }

  settleGoal(
    id: SessionId,
    projectId: string,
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
      await this.save({ ...current, goal });
      return goal;
    });
  }

  setScheduledSource(
    id: SessionId,
    source: NonNullable<Conversation["scheduledSource"]>,
    isBusy?: () => boolean,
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
        const busy = isBusy
          ? isBusy()
          : !!current.run &&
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
        const busy = isBusy
          ? isBusy()
          : !!current.run &&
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
      await this.save({ ...current, scheduledSource: source });
    });
  }

  setScheduledRoleExecution(
    id: SessionId,
    projectId: string,
    owner: string,
    authorizationProjectId: string,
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
      await this.save({
        ...current,
        delegateExecution: structuredClone(execution),
      });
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
      const current = (await this.repository.get(id)) ?? this.drafts.get(id);
      if (!current) return;
      await this.save(
        conversationTombstone({
          ...current,
          ...(current.deletedAt
            ? current.pendingPluginCleanup
              ? { pendingPluginCleanup: current.pendingPluginCleanup }
              : {}
            : cleanup
              ? {
                  pendingPluginCleanup: {
                    ...cleanup,
                    owners: [...new Set(cleanup.owners)],
                  },
                }
              : {}),
        }),
      );
      this.claimedInputs.clear(id);
      this.drafts.remove(id);
    });
  }

  async pendingPluginCleanups(): Promise<
    (import("@anypal/contracts").SessionDeletedEvent & {
      owners: readonly string[];
    })[]
  > {
    const result: (import("@anypal/contracts").SessionDeletedEvent & {
      owners: readonly string[];
    })[] = [];
    for (const summary of await this.repository.list()) {
      const conversation = await this.repository.get(summary.id);
      if (
        !conversation?.deletedAt ||
        !conversation.pendingPluginCleanup?.owners.length
      )
        continue;
      result.push({
        sessionId: conversation.id,
        projectId: conversation.projectId,
        ...conversation.pendingPluginCleanup,
      });
    }
    return result;
  }

  acknowledgePluginCleanup(id: SessionId, owner: string): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.repository.get(id);
      if (!current?.deletedAt || !current.pendingPluginCleanup) return;
      await this.save({
        ...current,
        pendingPluginCleanup: {
          ...current.pendingPluginCleanup,
          owners: current.pendingPluginCleanup.owners.filter(
            (id) => id !== owner,
          ),
        },
      });
    });
  }

  async create(
    projectId: string,
    options?: { hidden?: boolean },
  ): Promise<Conversation> {
    const now = new Date().toISOString();
    const conversation: Conversation = {
      projectId,
      id: randomUUID() as SessionId,
      title: "新对话",
      createdAt: now,
      updatedAt: now,
      ...(options?.hidden ? { hidden: true } : {}),
      messages: [],
    };
    // A new conversation is only a draft. Its first user message is the commit point.
    this.drafts.add(conversation);
    return conversation;
  }

  /** Commit child identity before starting its first run; no parent history is copied. */
  async createDelegate(
    projectId: string,
    source: NonNullable<Conversation["delegationSource"]>,
    execution: NonNullable<Conversation["delegateExecution"]>,
  ): Promise<Conversation> {
    const now = new Date().toISOString();
    const parent = await this.get(source.parentSessionId);
    const child: Conversation = {
      id: randomUUID() as SessionId,
      projectId,
      title: source.agentName.slice(0, 120),
      createdAt: now,
      updatedAt: now,
      messages: [],
      delegationSource: source,
      delegateExecution: execution,
      ...(parent?.assistant && parent.workspaceBinding
        ? { workspaceBinding: { ...parent.workspaceBinding } }
        : {}),
      ...(parent?.assistant
        ? { assistant: { id: parent.assistant.id, kind: "task" as const } }
        : {}),
    };
    await this.save(child);
    this.emitCreated(child);
    return child;
  }

  /** Discard only unsaved new conversations after their project has been removed. */
  discardDrafts(projectId: string): void {
    this.drafts.discardProject(projectId);
  }

  appendMessage(
    id: SessionId,
    message: ChatMessage,
    projectId?: string,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const stored = await this.repository.get(id);
      if (stored && projectId !== undefined && stored.projectId !== projectId)
        throw new Error("对话不属于该项目");
      if (!stored && !projectId) throw new Error("新对话必须指定项目");
      if (stored?.deletedAt) {
        if (message.role === "user") throw new Error("对话已删除");
        return stored; // Discard a late model result without reviving the tombstone.
      }
      if (!stored && (message.role !== "user" || !message.content.trim()))
        throw new Error("对话不存在或首条消息为空");
      const current: Conversation = stored ?? {
        projectId: projectId!,
        id,
        title: "新对话",
        createdAt: message.createdAt,
        updatedAt: message.createdAt,
        messages: [],
      };
      const title =
        current.messages.length === 0 && message.role === "user"
          ? displayMessageContent(message).trim().slice(0, 32) || current.title
          : current.title;
      const conversation: Conversation = {
        ...current,
        title,
        updatedAt: message.createdAt,
        messages: [...current.messages, message],
      };
      await this.save(conversation);
      if (!stored) this.emitCreated(conversation);
      this.drafts.remove(id);
      return conversation;
    });
  }

  /** Commit one user-invoked composer result, including a still-unsent draft. */
  appendUiMessage(
    id: SessionId,
    projectId: string,
    message: ChatMessage,
  ): Promise<Conversation> {
    if (message.role !== "assistant" || !message.content.trim())
      throw new Error("Invalid UI message");
    return this.serialize(id, async () => {
      const current = (await this.repository.get(id)) ?? this.drafts.get(id);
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
      await this.save(next);
      this.drafts.remove(id);
      return next;
    });
  }

  appendToolTurn(
    id: SessionId,
    messages: readonly ChatMessage[],
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current) return;
      await this.save({
        ...commitToolExecution(current, messages),
        messages: [...current.messages, ...messages],
        pendingInputs: (current.pendingInputs ?? []).filter(
          (item) => !messages.some((message) => message.id === item.id),
        ),
        updatedAt: new Date().toISOString(),
        ...(current.run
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
      this.claimedInputs.releaseMany(
        id,
        messages.map((message) => message.id),
      );
    });
  }

  queueInput(
    id: SessionId,
    projectId: string,
    message: ChatMessage,
    canAccept: () => boolean,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current || current.projectId !== projectId || !canAccept())
        throw new Error("任务已结束或不可追加，请重新发送");
      if ((current.pendingInputs?.length ?? 0) >= 16)
        throw new Error("待处理指令过多");
      await this.save({
        ...current,
        pendingInputs: [...(current.pendingInputs ?? []), message],
      });
    });
  }

  saveToolExecution(
    id: SessionId,
    runId: RunId,
    update: ToolExecutionUpdate,
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current) throw new Error("对话已删除，不能继续执行工具");
      const value = updateToolExecution(current, runId, update);
      await this.save({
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

  recoverToolExecution(id: SessionId, projectId: string): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current) return;
      if (current.projectId !== projectId) throw new Error("对话不属于该项目");
      if (current.toolExecution) await this.save(recoverToolExecution(current));
    });
  }

  readPendingInputs(
    id: SessionId,
    closeIfEmpty: () => void,
    claim = true,
    limit = Number.POSITIVE_INFINITY,
    mode: "all" | "steer" = "all",
  ): Promise<readonly ChatMessage[]> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      const pending = current?.pendingInputs ?? [];
      const inputs = (
        mode === "steer"
          ? pending.filter((item) => item.queueTiming === "steer")
          : pending
      ).slice(0, limit);
      if (claim && inputs.length)
        this.claimedInputs.claimMany(
          id,
          inputs.map((item) => item.id),
        );
      if (!inputs.length) closeIfEmpty();
      return inputs; // Acknowledge only when appendToolTurn atomically persists them.
    });
  }

  releaseQueuedInput(id: SessionId, messageId: string): Promise<void> {
    return this.serialize(id, async () => {
      this.claimedInputs.release(id, messageId);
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
      await this.save({ ...current, contextCheckpoint: checkpoint });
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
