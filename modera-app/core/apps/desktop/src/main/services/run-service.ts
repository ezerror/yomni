import { CliToolProjection } from "../connections/tool-projection";
import {
  ModelLimitError,
  ModelStreamInterruptedError,
} from "@modera/contracts";
import type { AgentRuntimeFactory } from "@modera/contracts";
import type { AttachmentService } from "../extensions/attachment-service";
import { buildRunObservation } from "./run-observation";
import { ObservationReplay } from "./observation-replay";
import { randomUUID } from "node:crypto";
import { resolveModelBudget } from "@modera/model-catalog";
import type {
  ModelAdapter,
  SessionId,
  ChatMessage,
  RunEvent,
  RunId,
  RunSnapshot,
  StartRunInput,
  StartedRun,
} from "@modera/contracts";
import { SessionEventJournal, type ToolExecutor } from "@modera/agent-host";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";
import { RunMetricsTracker } from "./run-metrics";
import { RunLiveState } from "./run-live-state";
import { withUserImages } from "../model/user-image-adapter";

export type RunEventSink = (event: RunEvent) => void;
type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;
export type ModelAdapterFactory = (
  profile: ResolvedProfile,
  input: StartRunInput,
) => ModelAdapter;

interface ActiveRun {
  readonly selection: import("@modera/contracts").ModelSelection;
  readonly external: boolean;
  readonly profileId: string;
  readonly model: string;
  readonly projectId: string;
  acceptingInput: boolean;
  readonly sessionId: StartRunInput["sessionId"];
  readonly controller: AbortController;
}

interface PendingTerminal {
  readonly observation?: import("@modera/contracts").PendingRunObservation;
  readonly projectId: string;
  readonly runId: RunId;
  readonly status: "completed" | "cancelled" | "failed";
  readonly message?: ChatMessage;
  readonly error?: string;
}

interface PendingStart {
  readonly projectId: string;
  readonly runId: RunId;
}

class TerminalPersistenceError extends Error {
  constructor(cause: unknown) {
    super("Run terminal state could not be confirmed", { cause });
    this.name = "TerminalPersistenceError";
  }
}

export class RunService {
  async inspectScheduledTarget(
    target: import("@modera/contracts").ScheduledRunTarget,
    runId?: string,
  ): ReturnType<import("@modera/contracts").PluginSchedulingApi["inspect"]> {
    const conversation = await this.conversations.get(
      target.sessionId as SessionId,
    );
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.archived ||
      conversation.projectId !== target.projectId
    )
      throw new Error("Scheduled conversation is unavailable");
    const busy =
      this.starting.has(target.sessionId as SessionId) ||
      [...this.active.values()].some(
        (active) => active.sessionId === target.sessionId,
      );
    if (runId && this.active.has(runId as RunId)) {
      const active = this.active.get(runId as RunId)!;
      if (
        active.sessionId !== target.sessionId ||
        active.projectId !== target.projectId
      )
        throw new Error("Run scope mismatch");
      return { busy, outcome: "running" };
    }
    if (runId && conversation.run?.runId === runId) {
      const status = conversation.run.status;
      return {
        busy,
        outcome:
          status === "completed" ||
          status === "cancelled" ||
          status === "failed"
            ? status
            : "interrupted",
      };
    }
    return { busy, outcome: "unknown" };
  }
  captureScheduledTarget(
    context: import("@modera/contracts").ToolContext,
  ): import("@modera/contracts").ScheduledRunTarget {
    context.signal.throwIfAborted();
    const active = this.active.get(context.runId as RunId);
    if (
      !active ||
      active.projectId !== context.projectId ||
      active.sessionId !== context.sessionId
    )
      throw new Error("Scheduling requires the current live conversation");
    return {
      projectId: active.projectId,
      sessionId: active.sessionId,
      selection: { ...active.selection },
    };
  }
  private readonly cleanupShutdown = new AbortController();
  private cleanupRunning: Promise<void> | undefined;
  private cleanupTimer: ReturnType<typeof setInterval> | undefined;
  startSessionCleanupReplay(): Promise<void> {
    if (this.cleanupShutdown.signal.aborted) return Promise.resolve();
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(() => {
        void this.processSessionCleanups().catch((error) =>
          console.warn("[Session cleanup replay]", error),
        );
      }, 60_000);
      this.cleanupTimer.unref();
    }
    return this.processSessionCleanups();
  }
  private cleanupRevision = 0;
  private readonly pendingCleanupOwners = new Set<string>();
  async deleteSession(
    sessionId: SessionId,
    forgetDerivedData = false,
  ): Promise<void> {
    const owners = this.sessionCleanup?.owners() ?? [];
    let cleanupFailure: { error: unknown } | undefined;
    try {
      await this.conversations.delete(sessionId, { owners, forgetDerivedData });
    } catch (error) {
      // A tombstone may already be durable when a later file unlink fails.
      // Revoke execution and derived recall even though the caller must retry cleanup.
      if (await this.conversations.get(sessionId)) throw error;
      cleanupFailure = { error };
    }
    this.cleanupRevision++;
    owners.forEach((owner) => this.pendingCleanupOwners.add(owner));
    this.sessionCleanup?.setPending?.([...this.pendingCleanupOwners]);
    this.cancelSession(sessionId);
    // Deletion remains durable even when a plugin is disabled or cleanup fails.
    void this.processSessionCleanups().catch((error) =>
      console.warn("[Session cleanup]", error),
    );
    if (cleanupFailure) throw cleanupFailure.error;
  }
  processSessionCleanups(): Promise<void> {
    if (this.cleanupRunning) return this.cleanupRunning;
    const startedRevision = this.cleanupRevision;
    this.cleanupRunning = (async () => {
      if (!this.sessionCleanup || this.cleanupShutdown.signal.aborted) return;
      const events = await this.conversations.pendingPluginCleanups();
      events.forEach((event) =>
        event.owners.forEach((owner) => this.pendingCleanupOwners.add(owner)),
      );
      this.sessionCleanup.setPending?.([...this.pendingCleanupOwners]);
      for (const event of events) {
        for (const owner of event.owners) {
          if (this.cleanupShutdown.signal.aborted) return;
          try {
            if (
              await this.sessionCleanup.deliver(
                owner,
                event,
                this.cleanupShutdown.signal,
              )
            )
              await this.conversations.acknowledgePluginCleanup(
                event.sessionId as SessionId,
                owner,
              );
          } catch (error) {
            console.warn("[Session cleanup delivery]", owner, error);
          }
        }
      }
      const revision = this.cleanupRevision;
      const remaining = await this.conversations.pendingPluginCleanups();
      if (revision === this.cleanupRevision) {
        this.pendingCleanupOwners.clear();
        remaining.forEach((event) =>
          event.owners.forEach((owner) => this.pendingCleanupOwners.add(owner)),
        );
        this.sessionCleanup.setPending?.([...this.pendingCleanupOwners]);
      }
    })().finally(() => {
      this.cleanupRunning = undefined;
      // A second deletion may arrive after this pass captured its queue snapshot.
      // Drain that new work promptly, without spinning on unchanged disabled owners.
      if (
        this.cleanupRevision !== startedRevision &&
        !this.cleanupShutdown.signal.aborted
      )
        void this.processSessionCleanups().catch((error) =>
          console.warn("[Session cleanup follow-up]", error),
        );
    });
    return this.cleanupRunning;
  }
  private readonly observationControllers = new Map<
    string,
    { sessionId: string; controller: AbortController }
  >();
  private replay: ObservationReplay | undefined;
  private manualObservations = new Set<string>();
  async requestObservation(
    owner: string,
    context: import("@modera/contracts").ToolContext,
    selection: import("@modera/contracts").ModelSelection,
    deliver: (
      event: import("@modera/contracts").CompletedRunObservation,
      generate: import("@modera/contracts").ObservationGenerator,
      signal: AbortSignal,
    ) => Promise<"done" | "retry">,
  ): Promise<void> {
    context.signal.throwIfAborted();
    const key = JSON.stringify([owner, context.sessionId]);
    if (this.manualObservations.has(key))
      throw new Error("Extraction already running");
    if (
      [...this.active.values()].some(
        (run) => run.sessionId === context.sessionId,
      )
    )
      throw new Error("Wait for the current reply to finish");
    this.manualObservations.add(key);
    const controller = new AbortController();
    const runId = randomUUID() as import("@modera/contracts").RunId;
    this.observationControllers.set(runId, {
      sessionId: context.sessionId,
      controller,
    });
    const signal = AbortSignal.any([
      context.signal,
      controller.signal,
      AbortSignal.timeout(90_000),
    ]);
    try {
      const conversation = await this.conversations.get(
        context.sessionId as import("@modera/contracts").SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== context.projectId
      )
        throw new Error("Conversation unavailable");
      const messages = conversation.messages.slice(-12);
      const first = messages.find((message) => message.role === "user");
      if (!first) throw new Error("No conversation content to extract");
      const event = buildRunObservation(
        {
          projectId: conversation.projectId,
          sessionId: conversation.id,
          runId: `manual:${messages.at(-1)!.id}`,
          profileId: selection.profileId,
          reasoningEffort: selection.reasoningEffort,
        },
        messages,
        first.id,
      );
      if (!event) throw new Error("No conversation content to extract");
      const profile = await this.models.resolve(selection.profileId);
      const input: StartRunInput = {
        projectId: conversation.projectId,
        sessionId: conversation.id,
        selection,
        content: "",
      };
      signal.throwIfAborted();
      const outcome = await deliver(
        { ...event, profileName: profile.name, trigger: "manual" },
        async (instructions, taskSignal, onUsage) => {
          const combined = AbortSignal.any([signal, taskSignal]);
          let output = "";
          for await (const item of this.createAdapter(profile, input).stream({
            sessionId: conversation.id,
            runId,
            projectId: conversation.projectId,
            signal: combined,
            tools: [],
            messages: [
              {
                id: randomUUID(),
                role: "user",
                content: instructions,
                createdAt: new Date().toISOString(),
              },
            ],
          })) {
            combined.throwIfAborted();
            if (item.type === "tool-call")
              throw new Error("Background generation cannot execute tools");
            if (item.type === "text-delta") output += item.text;
            if (item.type === "completed" && item.usage) onUsage?.(item.usage);
            if (output.length > 12000)
              throw new Error("Background output budget exceeded");
          }
          return output;
        },
        signal,
      );
      if (outcome !== "done")
        throw new Error("Extraction incomplete; try again later");
    } finally {
      controller.abort();
      this.observationControllers.delete(runId);
      this.manualObservations.delete(key);
    }
  }
  observationSchedule?: (
    items: readonly { projectId: string; queuedAt: number; checkAt?: number }[],
  ) => void;
  async initializeObservationReplay(path: string): Promise<void> {
    if (!this.observeRun) return;
    this.replay = new ObservationReplay(
      path,
      async (ticket, shutdown) => {
        const controller = new AbortController();
        this.observationControllers.set(ticket.runId, {
          sessionId: ticket.sessionId,
          controller,
        });
        const sourceSignal = AbortSignal.any([controller.signal, shutdown]);
        try {
          const discard = async () => {
            await this.conversations.acknowledgeObservation(
              ticket.sessionId,
              ticket.projectId,
              ticket.runId,
            );
            return "drop" as const;
          };
          const conversation = await this.conversations.get(ticket.sessionId);
          if (!conversation || conversation.projectId !== ticket.projectId)
            return discard();
          if (
            [...this.active.values()].some(
              (run) => run.sessionId === ticket.sessionId,
            )
          )
            return "retry";
          const end = conversation.messages.findIndex(
            (message) => message.id === ticket.endMessageId,
          );
          if (end < 0) return discard();
          const observation = buildRunObservation(
            {
              ...ticket,
              profileId: ticket.selection.profileId,
              reasoningEffort: ticket.selection.reasoningEffort,
            },
            conversation.messages.slice(0, end + 1),
            ticket.startMessageId,
          );
          if (!observation) return discard();
          const profile = await this.models.resolve(ticket.selection.profileId);
          const input: StartRunInput = {
            projectId: ticket.projectId,
            sessionId: ticket.sessionId,
            selection: ticket.selection,
            content: "",
          };
          const outcome =
            (await this.observeRun!(
              { ...observation, profileName: profile.name },
              async (instructions, signal, onUsage) => {
                const combined = AbortSignal.any([signal, sourceSignal]);
                let output = "";
                for await (const event of this.createAdapter(
                  profile,
                  input,
                ).stream({
                  sessionId: ticket.sessionId,
                  runId: ticket.runId,
                  projectId: ticket.projectId,
                  signal: combined,
                  tools: [],
                  messages: [
                    {
                      id: randomUUID(),
                      role: "user",
                      content: instructions,
                      createdAt: new Date().toISOString(),
                    },
                  ],
                })) {
                  combined.throwIfAborted();
                  if (event.type === "tool-call")
                    throw new Error(
                      "Background generation cannot execute tools",
                    );
                  if (event.type === "text-delta") output += event.text;
                  if (event.type === "completed" && event.usage)
                    onUsage?.(event.usage);
                  if (output.length > 12000)
                    throw new Error("Background output budget exceeded");
                }
                return output;
              },
              sourceSignal,
            )) ?? "done";
          if (outcome === "done")
            await this.conversations.acknowledgeObservation(
              ticket.sessionId,
              ticket.projectId,
              ticket.runId,
            );
          return outcome;
        } finally {
          this.observationControllers.delete(ticket.runId);
        }
      },
      undefined,
      async () => {
        for (const intent of await this.conversations.pendingObservationIntents())
          await this.replay!.enqueue(intent);
      },
      (items) => this.observationSchedule?.(items),
    );
    try {
      await this.replay.initialize();
      this.replay.start();
    } catch (error) {
      await this.replay.close();
      this.replay = undefined;
      throw error;
    }
  }
  async closeObservationReplay(): Promise<void> {
    this.cleanupShutdown.abort();
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = undefined;
    await Promise.all([this.replay?.close(), this.cleanupRunning]);
  }
  private readonly active = new Map<RunId, ActiveRun>();
  private readonly starting = new Map<StartRunInput["sessionId"], symbol>();
  private readonly executions = new Map<RunId, Promise<void>>();

  async deleteMessageTurn(sessionId: SessionId, projectId: string, messageId: string, revision: string): Promise<void> {
    if (this.starting.has(sessionId) || this.pendingStarts.has(sessionId) || this.pendingTerminals.has(sessionId) ||
      [...this.active.values()].some(run => run.sessionId === sessionId))
      throw new Error("Wait for the current task to finish before deleting messages");
    const token = Symbol("delete message turn");
    this.starting.set(sessionId, token);
    try {
      await this.conversations.deleteMessageTurn(sessionId, projectId, messageId, revision);
    } finally {
      if (this.starting.get(sessionId) === token) this.starting.delete(sessionId);
    }
  }

  async interruptWithQueued(input: Omit<StartRunInput, "content" | "attachmentIds"> & { messageId: string }): Promise<StartedRun> {
    if (this.starting.has(input.sessionId)) throw new Error("当前对话已有任务正在启动");
    const token = Symbol("interrupt with queued message");
    this.starting.set(input.sessionId, token);
    let claimed = false;
    try {
      const conversation = await this.conversations.get(input.sessionId);
      if (!conversation || conversation.projectId !== input.projectId || !conversation.pendingInputs?.some(item => item.id === input.messageId))
        throw new Error("Queued input unavailable");
      const active = [...this.active.entries()].find(([, run]) => run.sessionId === input.sessionId);
      if (active) {
        const execution = this.executions.get(active[0]);
        if (!execution) throw new Error("Task is still starting; retry shortly");
        active[1].acceptingInput = false;
        active[1].controller.abort();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([execution, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Current task has not stopped; queued message preserved")), 30000);
          })]);
        } finally { if (timer) clearTimeout(timer); }
      }
      const queued = await this.conversations.claimQueuedInput(input.sessionId, input.projectId, input.messageId);
      claimed = true;
      return await this.startReserved({ ...input, content: queued.content, attachmentIds: queued.attachments?.map(file => file.id) ?? [] }, queued, token);
    } catch (error) {
      if (claimed) await this.recordQueueFailure(input, input.messageId, error);
      throw error;
    } finally {
      if (claimed) await this.conversations.releaseQueuedInput(input.sessionId, input.messageId);
      if (this.starting.get(input.sessionId) === token) this.starting.delete(input.sessionId);
    }
  }
  private readonly pendingTerminals = new Map<
    StartRunInput["sessionId"],
    PendingTerminal
  >();
  private readonly pendingStarts = new Map<
    StartRunInput["sessionId"],
    PendingStart
  >();
  private readonly live = new RunLiveState();

  constructor(
    private readonly conversations: ConversationService,
    private readonly models: ModelProfileService,
    private readonly journal: SessionEventJournal,
    private readonly emit: RunEventSink,
    private readonly createAdapter: ModelAdapterFactory = (profile, input) =>
      models.createAdapter(profile, input),
    private readonly executor?: ToolExecutor,
    private readonly workspacePath: (
      projectId: string,
    ) => string | undefined = () => undefined,
    private readonly attachments?: AttachmentService,
    private readonly collectContext?: import("@modera/contracts").AgentRuntimeDependencies["collectContext"],
    private readonly collectPromptSections?: import("@modera/contracts").AgentRuntimeDependencies["collectPromptSections"],
    private readonly observeRun?: (
      event: import("@modera/contracts").CompletedRunObservation,
      generate: import("@modera/contracts").ObservationGenerator,
      signal?: AbortSignal,
    ) => Promise<void | "done" | "retry">,
    private readonly sessionCleanup?: {
      owners(): string[];
      setPending?(owners: readonly string[]): void;
      deliver(
        owner: string,
        event: import("@modera/contracts").SessionDeletedEvent,
        signal: AbortSignal,
      ): Promise<boolean>;
    },
    private readonly createAgent: AgentRuntimeFactory = () => {
      throw new Error(
        "AGENT_UNAVAILABLE: configure an enabled Agent runtime provider",
      );
    },
  ) {}

  async list(): Promise<readonly RunSnapshot[]> {
    return this.live.merge(await this.conversations.listRuns());
  }

  async start(input: StartRunInput): Promise<StartedRun> {
    // Reserve before profile/storage awaits: a competing start must never
    // reconcile the checkpoint belonging to a live execution.
    if (this.starting.has(input.sessionId))
      throw new Error("当前对话已有任务正在启动");
    const token = Symbol("starting run");
    this.starting.set(input.sessionId, token);
    try {
      return await this.startReserved(input, undefined, token);
    } finally {
      if (this.starting.get(input.sessionId) === token)
        this.starting.delete(input.sessionId);
    }
  }

  async retryQueued(input: Omit<StartRunInput, "content" | "attachmentIds">): Promise<StartedRun> {
    if (this.starting.has(input.sessionId) || [...this.active.values()].some(run => run.sessionId === input.sessionId))
      throw new Error("当前对话已有任务正在运行或启动");
    const token = Symbol("retry queued input");
    this.starting.set(input.sessionId, token);
    let claimedId: string | undefined;
    try {
      const conversation = await this.conversations.get(input.sessionId);
      if (!conversation || conversation.projectId !== input.projectId) throw new Error("Conversation unavailable");
      const queued = (await this.conversations.readPendingInputs(input.sessionId, () => {}, true, 1))[0];
      if (!queued) throw new Error("No queued input remaining");
      claimedId = queued.id;
      return await this.startReserved({ ...input, content: queued.content, attachmentIds: queued.attachments?.map(file => file.id) ?? [] }, queued, token);
    } catch (error) {
      if (claimedId) await this.recordQueueFailure(input, claimedId, error);
      throw error;
    } finally {
      if (claimedId) await this.conversations.releaseQueuedInput(input.sessionId, claimedId);
      if (this.starting.get(input.sessionId) === token) this.starting.delete(input.sessionId);
    }
  }

  private async startReserved(
    input: StartRunInput,
    queued?: ChatMessage,
    token?: symbol,
  ): Promise<StartedRun> {
    const content = input.content.trim();
    const workspacePath = this.workspacePath(input.projectId);
    if (!content && !input.attachmentIds?.length)
      throw new Error("消息不能为空");
    const attachments = await this.resolveAttachments(input.attachmentIds);
    if (
      [...this.active.values()].some((run) => run.sessionId === input.sessionId)
    ) {
      throw new Error("当前对话已有任务仍在执行");
    }
    await this.reconcileStart(input.sessionId, input.projectId);
    await this.reconcileTerminal(input.sessionId, input.projectId);
    const profile = await this.models.resolve(input.selection.profileId);
    if (profile.connection?.kind !== "agent" && attachments.some(file => file.mimeType.startsWith("image/"))) {
      if (attachments.some(file => file.mimeType.startsWith("image/") && !["image/png", "image/jpeg"].includes(file.mimeType)))
        throw new Error("仅支持直接发送 PNG/JPEG 图片；请转换图片格式后重试");
      if (!await this.models.supportsImages(profile, input.selection.model))
        throw new Error("当前模型未开启视觉输入；请在模型设置中确认支持视觉，或选择支持图片的模型");
      if (!this.attachments) throw new Error("图片存储不可用");
    }
    if (
      profile.connection?.kind === "agent" &&
      attachments.some((file) => {
        const config = profile.modelConfigurations?.[input.selection.model];
        return ["image/png", "image/jpeg"].includes(file.mimeType)
          ? !config?.cliImages
          : !config?.cliFiles ||
              ![
                "application/pdf",
                "text/plain",
                "text/markdown",
                "application/json",
              ].includes(file.mimeType);
      })
    )
      throw new Error("当前 CLI 不支持该附件格式");
    if (!profile.models.includes(input.selection.model))
      throw new Error("所选模型未启用");
    if (!profile.enabled)
      throw new Error("该 API 配置已禁用，请选择已启用的配置");
    await this.conversations.recoverToolExecution(
      input.sessionId,
      input.projectId,
    );
    const runId = randomUUID() as RunId;
    const controller = new AbortController();
    const now = new Date().toISOString();
    const pendingStart = { projectId: input.projectId, runId };
    this.pendingStarts.set(input.sessionId, pendingStart);
    let conversation;
    try {
      conversation = await this.conversations.beginRun(
        input.sessionId,
        input.projectId,
        queued ?? {
          id: randomUUID(),
          role: "user",
          content,
          createdAt: now,
          ...(attachments.length ? { attachments } : {}),
        },
        {
          version: 1,
          runId,
          status: "starting",
          phase: "model",
          startedAt: now,
          updatedAt: now,
        },
        queued?.id,
      );
    } catch (error) {
      // Keep the attempt if verification is temporarily unreadable. A later
      // explicit start must confirm this exact run before proceeding.
      await this.reconcileStart(input.sessionId, input.projectId).catch(
        () => undefined,
      );
      throw error;
    }
    if (this.pendingStarts.get(input.sessionId) === pendingStart)
      this.pendingStarts.delete(input.sessionId);
    this.active.set(runId, {
      selection: { ...input.selection },
      external: profile.connection?.kind === "agent",
      profileId: input.selection.profileId,
      model: input.selection.model,
      sessionId: input.sessionId,
      projectId: input.projectId,
      acceptingInput: true,
      controller,
    });
    this.live.begin({
      ...conversation.run!,
      projectId: input.projectId,
      sessionId: input.sessionId,
    });
    try {
      controller.signal.throwIfAborted();
      // Deletion may have completed while the first message was being persisted.
      if (!(await this.conversations.get(input.sessionId))) {
        this.active.delete(runId);
        throw new Error("对话已删除");
      }
      if (token && this.starting.get(input.sessionId) === token)
        this.starting.delete(input.sessionId);
      const execution = this.execute(
        input,
        runId,
        conversation.messages,
        profile,
        controller,
        workspacePath,
      ).catch(() => {
        // Storage can also fail while recording the failure. Preserve the checkpoint
        // and notify every projection without relying on the unavailable journal.
        try {
          this.emit(
            this.live.apply({
              type: "run.failed",
              sessionId: input.sessionId,
              runId,
              message:
                "任务状态保存失败；已停止执行。请检查存储，重新打开对话后确认恢复状态。",
            }),
          );
        } catch {
          /* The window may already be closed. */
        }
      });
      this.executions.set(runId, execution);
      void execution.finally(() => this.executions.delete(runId));
      return { runId };
    } catch (error) {
      this.active.delete(runId);
      throw error;
    }
  }

  cancel(runId: RunId): boolean {
    const active = this.active.get(runId);
    if (!active) return false;
    active.controller.abort();
    return true;
  }

  async enqueue(input: {
    runId: RunId;
    sessionId: StartRunInput["sessionId"];
    projectId: string;
    content: string;
    attachmentIds?: readonly string[];
    timing?: "after-turn" | "steer";
  }): Promise<void> {
    const active = this.active.get(input.runId);
    const content = input.content.trim();
    if (
      !active ||
      active.sessionId !== input.sessionId ||
      active.projectId !== input.projectId ||
      (!content && !input.attachmentIds?.length) ||
      content.length > 100_000
    )
      throw new Error("无效的追加指令");
    const attachments = await this.resolveAttachments(input.attachmentIds);
    if (input.timing === "steer" && active.external)
      throw new Error("当前 Agent 连接不支持运行中调整方向，可使用排队");
    if (active.external && attachments.length) {
      const profile = await this.models.resolve(active.profileId);
      const config = profile.modelConfigurations?.[active.model];
      if (
        attachments.some((file) =>
          ["image/png", "image/jpeg"].includes(file.mimeType)
            ? !config?.cliImages
            : !config?.cliFiles ||
              ![
                "application/pdf",
                "text/plain",
                "text/markdown",
                "application/json",
              ].includes(file.mimeType),
        )
      )
        throw new Error("当前 CLI 不支持该附件格式");
    } else if (!active.external && attachments.some(file => file.mimeType.startsWith("image/"))) {
      const profile = await this.models.resolve(active.profileId);
      if (attachments.some(file => file.mimeType.startsWith("image/") && !["image/png", "image/jpeg"].includes(file.mimeType)))
        throw new Error("仅支持直接发送 PNG/JPEG 图片；请转换图片格式后重试");
      if (!await this.models.supportsImages(profile, active.model))
        throw new Error("当前模型未开启视觉输入；请在模型设置中确认支持视觉，或选择支持图片的模型");
    }
    await this.conversations.queueInput(
      input.sessionId,
      input.projectId,
      {
        id: randomUUID(),
        role: "user",
        ...(attachments.length ? { attachments } : {}),
        queueTiming: input.timing === "steer" ? "steer" : "after-turn",
        content,
        createdAt: new Date().toISOString(),
      },
      () =>
        this.active.get(input.runId) === active &&
        active.acceptingInput &&
        !active.controller.signal.aborted,
    );
    await this.publish({
      type: "run.input.queued",
      sessionId: input.sessionId,
      runId: input.runId,
    });
  }

  async steerQueued(input: { runId: RunId; sessionId: StartRunInput["sessionId"]; projectId: string; messageId: string }): Promise<void> {
    const active = this.active.get(input.runId);
    if (!active || active.sessionId !== input.sessionId || active.projectId !== input.projectId || !active.acceptingInput || active.controller.signal.aborted)
      throw new Error("当前任务已结束，无法调整方向");
    if (active.external) throw new Error("当前 Agent 连接不支持运行中调整方向，可使用排队");
    await this.conversations.changeQueuedInput(input.sessionId, input.projectId, input.messageId, { steer: true });
    await this.publish({ type: "run.queue.changed", sessionId: input.sessionId, runId: input.runId });
  }

  private async continueQueued(input: StartRunInput) {
    if (this.starting.has(input.sessionId)) return;
    const token = Symbol("queued turn");
    this.starting.set(input.sessionId, token);
    let claimedId: string | undefined;
    try {
      const queued = (
        await this.conversations.readPendingInputs(input.sessionId, () => {}, true, 1)
      )[0];
      if (!queued) return;
      claimedId = queued.id;
      await this.startReserved(
        {
          ...input,
          content: queued.content,
          attachmentIds: queued.attachments?.map((file) => file.id) ?? [],
        },
        queued,
        token,
      );
    } catch (error) {
      if (claimedId) await this.recordQueueFailure(input, claimedId, error);
      console.warn("[Queued input]", error);
    } finally {
      if (claimedId) await this.conversations.releaseQueuedInput(input.sessionId, claimedId);
      if (this.starting.get(input.sessionId) === token)
        this.starting.delete(input.sessionId);
    }
  }

  private async recordQueueFailure(input: Pick<StartRunInput, "sessionId" | "projectId">, messageId: string, error: unknown): Promise<void> {
    try {
      await this.conversations.markQueuedInputFailed(input.sessionId, input.projectId, messageId, error instanceof Error ? error.message : String(error));
      const conversation = await this.conversations.get(input.sessionId);
      if (conversation?.run) this.emit({ type: "run.queue.changed", sessionId: input.sessionId, runId: conversation.run.runId });
    } catch (failure) { console.warn("[Queue failure checkpoint]", failure); }
  }

  private async resolveAttachments(ids?: readonly string[]) {
    if (!ids?.length) return [];
    if (!this.attachments) throw new Error("Attachments unavailable");
    return this.attachments.resolve(ids);
  }

  cancelAll(): void {
    for (const active of this.active.values()) active.controller.abort();
  }

  cancelSession(sessionId: StartRunInput["sessionId"]): void {
    for (const observation of this.observationControllers.values()) {
      if (observation.sessionId === sessionId) observation.controller.abort();
    }
    for (const run of this.active.values()) {
      if (run.sessionId === sessionId) run.controller.abort();
    }
  }

  private async execute(
    input: StartRunInput,
    runId: RunId,
    messages: readonly ChatMessage[],
    profile: ResolvedProfile,
    controller: AbortController,
    workspacePath?: string,
  ): Promise<void> {
    const cliTools = new CliToolProjection(
      input.sessionId,
      runId,
      async (messages) => {
        await this.conversations.appendToolTurn(input.sessionId, messages);
      },
      (event) => this.publish(event),
    );
    let content = "";
    let thinking = "";
    let messagePhase: ChatMessage["phase"];
    let finalReasoning: ChatMessage["reasoning"];
    const metrics = new RunMetricsTracker(
      input.selection.model,
      messages.map((message) => message.content).join("\n"),
    );
    let lastMetricsAt = 0;
    const publishMetrics = async (): Promise<void> => {
      lastMetricsAt = performance.now();
      await this.conversations.updateRunDraft(input.sessionId, runId, {
        content,
        thinking,
        metrics: metrics.snapshot(),
      });
      await this.publish({
        type: "run.metrics",
        sessionId: input.sessionId,
        runId,
        metrics: metrics.snapshot(),
      });
    };
    try {
      await this.conversations.updateRun(input.sessionId, runId, {
        status: "running",
        updatedAt: new Date().toISOString(),
      });
      await this.publish({
        type: "run.started",
        sessionId: input.sessionId,
        runId,
      });
      const loop =
        profile.connection?.kind === "agent" && this.models.connections
          ? await this.models.connections.runtime(profile.id, input)
          : this.createAgent({
              ...(this.collectContext
                ? { collectContext: this.collectContext }
                : {}),
              ...(this.collectPromptSections
                ? { collectPromptSections: this.collectPromptSections }
                : {}),
              takeInput: async (finishing) => {
                const active = this.active.get(runId);
                const steers = await this.conversations.readPendingInputs(input.sessionId, () => {}, true, Number.POSITIVE_INFINITY, "steer");
                if (finishing && active && !steers.length) active.acceptingInput = false;
                return steers;
              },
              context: resolveModelBudget(profile, input.selection.model),
              model: this.attachments
                ? withUserImages(this.createAdapter(profile, input), this.attachments)
                : this.createAdapter(profile, input),
              diagnostics: (event) =>
                console.info("[AgentLoop]", { runId, ...event }),
              ...(this.executor ? { executor: this.executor } : {}),
            });
      const checkpoint = (await this.conversations.get(input.sessionId))
        ?.contextCheckpoint;
      for await (const event of loop.run({
        ...(checkpoint ? { contextCheckpoint: checkpoint } : {}),
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId,
        messages,
        tools: [],
        ...(workspacePath ? { workspacePath } : {}),
        signal: controller.signal,
      })) {
        if (event.type === "external-tool") {
          if (profile.connection?.kind !== "agent")
            throw new Error("External tool events require a CLI connection");
          await cliTools.accept(event);
        } else if (event.type === "context-usage") {
          metrics.setContext(
            {
              inputTokens: event.inputTokens,
              inputBudget: event.inputBudget,
              ...(event.usage ? { usage: event.usage } : {}),
            },
            event.phase === "start",
          );
          if (event.phase === "start") metrics.resetThinking();
          await publishMetrics();
        } else if (event.type === "tool-round-prepared") {
          messagePhase = undefined;
          content = "";
          thinking = "";
          await this.conversations.saveToolExecution(input.sessionId, runId, {
            type: "prepared",
            assistant: event.assistant,
          });
        } else if (event.type === "context-compacting") {
          await this.publish({
            type: "run.compaction",
            state: "running",
            sessionId: input.sessionId,
            runId,
          });
        } else if (event.type === "context-compacted") {
          await this.conversations.saveContextCheckpoint(
            input.sessionId,
            event.checkpoint,
          );
          await this.publish({
            type: "run.compaction",
            state: "completed",
            sessionId: input.sessionId,
            runId,
          });
          console.info("[AgentLoop]", {
            runId,
            phase: "context-compacted",
            throughMessageId: event.checkpoint.throughMessageId,
          });
        } else if (event.type === "messages") {
          messagePhase = undefined;
          await this.conversations.appendToolTurn(
            input.sessionId,
            event.messages,
          );
          content = "";
          thinking = "";
          await this.publish({
            type: "run.step.saved",
            messages: event.messages,
            sessionId: input.sessionId,
            runId,
          });
        } else if (event.type === "tool-finished") {
          await this.conversations.saveToolExecution(input.sessionId, runId, {
            type: "result",
            message: event.message,
          });
          await this.publish({
            type: "tool.finished",
            message: event.message,
            sessionId: input.sessionId,
            runId,
          });
        } else if (event.type === "tool-started") {
          await this.conversations.saveToolExecution(input.sessionId, runId, {
            type: "dispatched",
            callId: event.call.id,
          });
          await this.publish({
            type: "tool.started",
            sessionId: input.sessionId,
            runId,
            name: event.call.name,
            call: event.call,
          });
        } else if (event.type === "message-phase") {
          messagePhase = event.phase;
          await this.publish({
            type: "model.message.phase",
            phase: event.phase,
            sessionId: input.sessionId,
            runId,
          });
        } else if (event.type === "text-delta") {
          content += event.text;
          metrics.addText(event.text);
          await this.publish({
            type: "model.text.delta",
            sessionId: input.sessionId,
            runId,
            delta: event.text,
          });
        } else if (event.type === "thinking-delta") {
          thinking += event.text;
          metrics.addThinking(event.text);
          await this.publish({
            type: "model.thinking.delta",
            sessionId: input.sessionId,
            runId,
            delta: event.text,
          });
        } else if (event.type === "completed") {
          finalReasoning = event.reasoning;
          metrics.setUsage(event.usage);
          break;
        }
        if (performance.now() - lastMetricsAt >= 250) await publishMetrics();
      }
      await cliTools.finish();
      if (controller.signal.aborted)
        throw new DOMException("Aborted", "AbortError");
      const assistantMessage: ChatMessage = {
        id: randomUUID(),
        role: "assistant",
        content,
        createdAt: new Date().toISOString(),
        thinking,
        ...(finalReasoning ? { reasoning: finalReasoning } : {}),
        metrics: metrics.snapshot(),
        outcome: "completed",
        ...(messagePhase ? { phase: messagePhase } : {}),
      };
      const startMessage = [...messages]
        .reverse()
        .find((message) => message.role === "user");
      if (this.replay && profile.connection?.kind !== "agent") {
        if (startMessage)
          await this.replay
            .enqueue({
              projectId: input.projectId,
              sessionId: input.sessionId,
              runId,
              startMessageId: startMessage.id,
              endMessageId: assistantMessage.id,
              selection: input.selection,
            })
            .catch((error) => console.warn("[Observation enqueue]", error));
      }
      await this.persistTerminal(input.sessionId, {
        projectId: input.projectId,
        runId,
        status: "completed",
        message: assistantMessage,
        ...(this.observeRun &&
        startMessage &&
        profile.connection?.kind !== "agent"
          ? {
              observation: {
                runId,
                startMessageId: startMessage.id,
                endMessageId: assistantMessage.id,
                selection: input.selection,
              },
            }
          : {}),
      });
      const active = this.active.get(runId);
      if (active) active.acceptingInput = false;
      const queuedInputs = await this.conversations.readPendingInputs(input.sessionId, () => {}, false);
      const hasQueuedInput = queuedInputs.length > 0;
      await this.publishCommitted(
        {
          type: "run.completed",
          sessionId: input.sessionId,
          runId,
          message: assistantMessage,
        },
        () => {
          this.active.delete(runId);
          if (hasQueuedInput) void this.continueQueued(input);
        },
      );
    } catch (error) {
      // The original terminal identity stays pending until storage can confirm it.
      // Never reinterpret an ambiguous commit as a new model failure.
      if (error instanceof TerminalPersistenceError) throw error;
      await cliTools.finish();
      const cancelled =
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError");
      const failureUsage =
        error instanceof ModelStreamInterruptedError
          ? error.usage
          : error instanceof ModelLimitError
            ? error.recovery?.usage
            : undefined;
      if (failureUsage) metrics.setUsage(failureUsage);
      const partial =
        content || thinking
          ? ({
              id: randomUUID(),
              role: "assistant",
              content,
              thinking,
              createdAt: new Date().toISOString(),
              metrics: metrics.snapshot(),
              outcome: cancelled ? "cancelled" : "failed",
              ...(messagePhase ? { phase: messagePhase } : {}),
            } satisfies ChatMessage)
          : undefined;
      const status = cancelled ? "cancelled" : "failed";
      const terminalError = cancelled
        ? undefined
        : error instanceof Error
          ? error.message
          : String(error);
      await this.persistTerminal(input.sessionId, {
        projectId: input.projectId,
        runId,
        status,
        ...(partial ? { message: partial } : {}),
        ...(terminalError ? { error: terminalError } : {}),
      });
      if (
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        await this.publishCommitted({
          type: "run.cancelled",
          sessionId: input.sessionId,
          runId,
        });
      } else {
        await this.publishCommitted({
          type: "run.failed",
          sessionId: input.sessionId,
          runId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      this.active.delete(runId);
    }
  }

  private async publish(event: RunEvent): Promise<void> {
    await this.journal.append({
      sessionId: event.sessionId,
      runId: event.runId,
      source: event.type.startsWith("model.") ? "model" : "kernel",
      type: event.type,
      payload: event,
    });
    this.emit(this.live.apply(event));
  }

  private async persistTerminal(
    sessionId: StartRunInput["sessionId"],
    terminal: PendingTerminal,
  ): Promise<void> {
    this.pendingTerminals.set(sessionId, terminal);
    try {
      await this.conversations.finishRun(
        sessionId,
        terminal.projectId,
        terminal.runId,
        terminal.status,
        terminal.message,
        terminal.error,
        terminal.observation,
      );
    } catch (error) {
      throw new TerminalPersistenceError(error);
    }
    if (this.pendingTerminals.get(sessionId) === terminal)
      this.pendingTerminals.delete(sessionId);
  }

  private async reconcileTerminal(
    sessionId: StartRunInput["sessionId"],
    projectId: string,
  ): Promise<void> {
    const terminal = this.pendingTerminals.get(sessionId);
    if (!terminal) return;
    if (terminal.projectId !== projectId) throw new Error("对话不属于该项目");
    try {
      await this.persistTerminal(sessionId, terminal);
    } catch {
      throw new Error("上次任务终态仍无法保存；请检查存储后重试");
    }
  }

  private async reconcileStart(
    sessionId: StartRunInput["sessionId"],
    projectId: string,
  ): Promise<void> {
    const pending = this.pendingStarts.get(sessionId);
    if (!pending) return;
    if (pending.projectId !== projectId) throw new Error("对话不属于该项目");
    try {
      await this.conversations.reconcileUnstartedRun(
        sessionId,
        projectId,
        pending.runId,
      );
      if (this.pendingStarts.get(sessionId) === pending)
        this.pendingStarts.delete(sessionId);
    } catch {
      throw new Error("上次任务启动状态仍无法确认；请检查存储后重试");
    }
  }

  private async publishCommitted(
    event: RunEvent,
    beforeEmit?: () => void,
  ): Promise<void> {
    try {
      await this.journal.append({
        sessionId: event.sessionId,
        runId: event.runId,
        source: "kernel",
        type: event.type,
        payload: event,
      });
    } catch (error) {
      console.warn("[RunService] terminal event journal unavailable", error);
    }
    beforeEmit?.();
    try {
      this.emit(this.live.apply(event));
    } catch {
      // The terminal state is already durable; a closed window must not roll it back.
    }
  }
}
