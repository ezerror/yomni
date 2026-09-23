import { randomUUID } from "node:crypto";
import { conversationTombstone } from "./conversation-tombstone";
import { archiveInterruptedOutput } from "./interrupted-output";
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
  RunLifecycle,
  RunLifecycleStatus,
  RunSnapshot,
  SessionId,
  RunId,
} from "@modera/contracts";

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
  "absent" | "reconciled" | "terminal" | "deleted" | "conflict";

export class ConversationService {
  private readonly drafts = new Map<SessionId, Conversation>();
  private readonly queues = new Map<SessionId, Promise<void>>();

  constructor(private readonly repository: ConversationRepository) {}

  async list(projectId: string): Promise<readonly ConversationSummary[]> {
    return (await this.repository.list()).filter(
      (item) => !item.deletedAt && item.projectId === projectId,
    );
  }

  async get(id: SessionId): Promise<Conversation | null> {
    const value = (await this.repository.get(id)) ?? this.drafts.get(id);
    return value?.deletedAt ? null : (value ?? null);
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
        const current = await this.repository.get(summary.id);
        if (!current) return;
        if (current.run && active.has(current.run.status)) {
          const now = new Date().toISOString();
          await this.repository.save({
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
          !this.repository.rebuildIndex &&
          JSON.stringify(summary.run) !== JSON.stringify(current.run)
        )
          await this.repository.save(current);
      });
    }
  }

  beginRun(
    id: SessionId,
    projectId: string,
    message: ChatMessage,
    run: RunLifecycle,
    queuedMessageId?: string,
  ): Promise<Conversation> {
    return this.serialize(id, async () => {
      const stored = await this.repository.get(id);
      if (stored && stored.projectId !== projectId)
        throw new Error("对话不属于该项目");
      if (stored?.deletedAt) throw new Error("对话已删除");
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
        title: current.messages.length
          ? current.title
          : message.content.trim().slice(0, 32) || current.title,
        run,
        updatedAt: message.createdAt,
        messages: queuedMessageId
          ? [...archiveInterruptedOutput(current), message]
          : [
              ...archiveInterruptedOutput(current),
              ...(current.pendingInputs ?? []),
              message,
            ],
        pendingInputs: queuedMessageId
          ? (current.pendingInputs ?? []).filter(
              (item) => item.id !== queuedMessageId,
            )
          : [],
      };
      await this.repository.save(value);
      this.drafts.delete(id);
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
      await this.repository.save({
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
      await this.repository.save({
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
    observation?: import("@modera/contracts").PendingRunObservation,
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
        await this.repository.save(stored);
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
      await this.repository.save({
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
    });
  }

  async pendingObservationIntents(): Promise<
    (import("@modera/contracts").PendingRunObservation & {
      sessionId: SessionId;
      projectId: string;
    })[]
  > {
    const result: (import("@modera/contracts").PendingRunObservation & {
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
      await this.repository.save({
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
      if (!current) throw new Error("对话不存在");
      const title = patch.title?.trim();
      if (title !== undefined && (!title || title.length > 120))
        throw new Error("对话名称应为 1–120 个字符");
      const value = { ...current, ...patch, title: title ?? current.title };
      await this.repository.save(value);
      return value;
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
      await this.repository.save(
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
      this.drafts.delete(id);
    });
  }

  async pendingPluginCleanups(): Promise<
    (import("@modera/contracts").SessionDeletedEvent & {
      owners: readonly string[];
    })[]
  > {
    const result: (import("@modera/contracts").SessionDeletedEvent & {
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
      await this.repository.save({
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

  async create(projectId: string): Promise<Conversation> {
    const now = new Date().toISOString();
    const conversation: Conversation = {
      projectId,
      id: randomUUID() as SessionId,
      title: "新对话",
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    // A new conversation is only a draft. Its first user message is the commit point.
    this.drafts.set(conversation.id, conversation);
    if (this.drafts.size > 100)
      this.drafts.delete(this.drafts.keys().next().value!);
    return conversation;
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
          ? message.content.trim().slice(0, 32) || current.title
          : current.title;
      const conversation: Conversation = {
        ...current,
        title,
        updatedAt: message.createdAt,
        messages: [
          ...current.messages,
          ...(message.role === "user" ? (current.pendingInputs ?? []) : []),
          message,
        ],
        ...(message.role === "user" ? { pendingInputs: [] } : {}),
      };
      await this.repository.save(conversation);
      this.drafts.delete(id);
      return conversation;
    });
  }

  appendToolTurn(
    id: SessionId,
    messages: readonly ChatMessage[],
  ): Promise<void> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      if (!current) return;
      await this.repository.save({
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
      await this.repository.save({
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
      await this.repository.save({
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
      if (current.toolExecution)
        await this.repository.save(recoverToolExecution(current));
    });
  }

  readPendingInputs(
    id: SessionId,
    closeIfEmpty: () => void,
  ): Promise<readonly ChatMessage[]> {
    return this.serialize(id, async () => {
      const current = await this.get(id);
      const inputs = current?.pendingInputs ?? [];
      if (!inputs.length) closeIfEmpty();
      return inputs; // Acknowledge only when appendToolTurn atomically persists them.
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
      await this.repository.save({ ...current, contextCheckpoint: checkpoint });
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
