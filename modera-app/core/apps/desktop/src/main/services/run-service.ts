import { CliToolProjection } from "../connections/tool-projection";
import {
  ModelLimitError,
  ModelStreamInterruptedError,
} from "@modera/contracts";
import type { AgentRuntimeFactory } from "@modera/contracts";
import type { AttachmentService } from "../extensions/attachment-service";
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
import { RunStreamProjector } from "./run-stream-projector";
import { RunLiveState } from "./run-live-state";
import { withUserImages } from "../model/user-image-adapter";
import { RunInputService } from "./run-input-service";
import { SessionCleanupService, type SessionCleanupDelivery } from "./session-cleanup-service";
import { RunObservationService } from "./run-observation-service";
import { RunCheckpointService, TerminalPersistenceError } from "./run-checkpoint-service";
import { SessionInputQueue, type EnqueueInput } from "./session-input-queue";
import { SessionSchedulingService } from "./session-scheduling-service";
import { RunRegistry } from "./run-registry";

export type RunEventSink = (event: RunEvent) => void;
type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;
export type ModelAdapterFactory = (
  profile: ResolvedProfile,
  input: StartRunInput,
) => ModelAdapter;

export class RunService {
  private readonly runInputs: RunInputService;
  private readonly cleanup: SessionCleanupService;
  private readonly observations: RunObservationService;
  private readonly checkpoints: RunCheckpointService;
  private readonly queue: SessionInputQueue;
  private readonly scheduling: SessionSchedulingService;
  private readonly registry = new RunRegistry();
  async inspectScheduledTarget(
    target: import("@modera/contracts").ScheduledRunTarget,
    runId?: string,
  ): ReturnType<import("@modera/contracts").PluginSchedulingApi["inspect"]> {
    return this.scheduling.inspect(target, runId);
  }
  captureScheduledTarget(
    context: import("@modera/contracts").ToolContext,
  ): import("@modera/contracts").ScheduledRunTarget {
    return this.scheduling.capture(context);
  }
  startSessionCleanupReplay(): Promise<void> {
    return this.cleanup.startReplay();
  }
  async deleteSession(
    sessionId: SessionId,
    forgetDerivedData = false,
  ): Promise<void> {
    return this.cleanup.deleteSession(sessionId, forgetDerivedData);
  }
  processSessionCleanups(): Promise<void> {
    return this.cleanup.process();
  }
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
    return this.observations.request(owner, context, selection, deliver);
  }
  set observationSchedule(callback: (
    items: readonly { projectId: string; queuedAt: number; checkAt?: number }[],
  ) => void) {
    this.observations.schedule = callback;
  }
  async initializeObservationReplay(path: string): Promise<void> {
    return this.observations.initializeReplay(path);
  }
  async closeObservationReplay(): Promise<void> {
    await Promise.all([this.observations.close(), this.cleanup.close()]);
  }
  async deleteMessageTurn(sessionId: SessionId, projectId: string, messageId: string, revision: string): Promise<void> {
    if (this.checkpoints.hasPending(sessionId) || this.registry.hasActiveSession(sessionId))
      throw new Error("Wait for the current task to finish before deleting messages");
    const token = this.registry.reserve(sessionId, "delete message turn");
    if (!token) throw new Error("Wait for the current task to finish before deleting messages");
    try {
      await this.conversations.deleteMessageTurn(sessionId, projectId, messageId, revision);
    } finally {
      this.registry.release(sessionId, token);
    }
  }

  async interruptWithQueued(input: Omit<StartRunInput, "content" | "attachmentIds"> & { messageId: string }): Promise<StartedRun> {
    const token = this.registry.reserve(input.sessionId, "interrupt with queued message");
    if (!token) throw new Error("当前对话已有任务正在启动");
    let claimed = false;
    try {
      const conversation = await this.conversations.get(input.sessionId);
      if (!conversation || conversation.projectId !== input.projectId || !conversation.pendingInputs?.some(item => item.id === input.messageId))
        throw new Error("Queued input unavailable");
      const active = this.registry.getForSession(input.sessionId);
      if (active) {
        const execution = this.registry.execution(active[0]);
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
      const queued = await this.queue.claim(input.sessionId, input.projectId, input.messageId);
      claimed = true;
      return await this.startReserved({ ...input, content: queued.content, attachmentIds: queued.attachments?.map(file => file.id) ?? [] }, queued, token);
    } catch (error) {
      if (claimed) await this.queue.recordFailure(input, input.messageId, error);
      throw error;
    } finally {
      if (claimed) await this.queue.release(input.sessionId, input.messageId);
      this.registry.release(input.sessionId, token);
    }
  }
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
    sessionCleanup?: SessionCleanupDelivery,
    private readonly createAgent: AgentRuntimeFactory = () => {
      throw new Error(
        "AGENT_UNAVAILABLE: configure an enabled Agent runtime provider",
      );
    },
  ) {
    this.runInputs = new RunInputService(models, attachments);
    this.scheduling = new SessionSchedulingService(conversations, this.registry);
    this.queue = new SessionInputQueue(
      conversations,
      this.runInputs,
      runId => this.registry.get(runId),
      event => this.publish(event),
      emit,
    );
    this.cleanup = new SessionCleanupService(conversations, sessionCleanup, id => this.cancelSession(id));
    this.checkpoints = new RunCheckpointService(conversations);
    this.observations = new RunObservationService(
      conversations, models, this.createAdapter,
      id => this.registry.hasActiveSession(id as SessionId), observeRun,
    );
  }

  async list(): Promise<readonly RunSnapshot[]> {
    return this.live.merge(await this.conversations.listRuns());
  }

  async start(input: StartRunInput): Promise<StartedRun> {
    // Reserve before profile/storage awaits: a competing start must never
    // reconcile the checkpoint belonging to a live execution.
    const token = this.registry.reserve(input.sessionId, "starting run");
    if (!token) throw new Error("当前对话已有任务正在启动");
    try {
      return await this.startReserved(input, undefined, token);
    } finally {
      this.registry.release(input.sessionId, token);
    }
  }

  async retryQueued(input: Omit<StartRunInput, "content" | "attachmentIds">): Promise<StartedRun> {
    if (this.registry.hasActiveSession(input.sessionId))
      throw new Error("当前对话已有任务正在运行或启动");
    const token = this.registry.reserve(input.sessionId, "retry queued input");
    if (!token) throw new Error("当前对话已有任务正在运行或启动");
    let claimedId: string | undefined;
    try {
      const conversation = await this.conversations.get(input.sessionId);
      if (!conversation || conversation.projectId !== input.projectId) throw new Error("Conversation unavailable");
      const queued = await this.queue.next(input.sessionId);
      if (!queued) throw new Error("No queued input remaining");
      claimedId = queued.id;
      return await this.startReserved({ ...input, content: queued.content, attachmentIds: queued.attachments?.map(file => file.id) ?? [] }, queued, token);
    } catch (error) {
      if (claimedId) await this.queue.recordFailure(input, claimedId, error);
      throw error;
    } finally {
      if (claimedId) await this.queue.release(input.sessionId, claimedId);
      this.registry.release(input.sessionId, token);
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
    if (this.registry.hasActiveSession(input.sessionId)) {
      throw new Error("当前对话已有任务仍在执行");
    }
    await this.checkpoints.reconcileStart(input.sessionId, input.projectId);
    await this.checkpoints.reconcileTerminal(input.sessionId, input.projectId);
    const { profile, attachments } = await this.runInputs.prepare(input);
    await this.conversations.recoverToolExecution(
      input.sessionId,
      input.projectId,
    );
    const runId = randomUUID() as RunId;
    const controller = new AbortController();
    const now = new Date().toISOString();
    this.checkpoints.markStart(input.sessionId, input.projectId, runId);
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
      await this.checkpoints.reconcileStart(input.sessionId, input.projectId).catch(
        () => undefined,
      );
      throw error;
    }
    this.checkpoints.clearStart(input.sessionId, runId);
    this.registry.activate(runId, {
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
        this.registry.deactivate(runId);
        throw new Error("对话已删除");
      }
      if (token) this.registry.release(input.sessionId, token);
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
      this.registry.trackExecution(runId, execution);
      return { runId };
    } catch (error) {
      this.registry.deactivate(runId);
      throw error;
    }
  }

  cancel(runId: RunId): boolean {
    return this.registry.cancel(runId);
  }

  async enqueue(input: EnqueueInput): Promise<void> {
    return this.queue.enqueue(input);
  }

  async steerQueued(input: { runId: RunId; sessionId: StartRunInput["sessionId"]; projectId: string; messageId: string }): Promise<void> {
    return this.queue.steer(input);
  }

  private async continueQueued(input: StartRunInput) {
    const token = this.registry.reserve(input.sessionId, "queued turn");
    if (!token) return;
    let claimedId: string | undefined;
    try {
      const queued = await this.queue.next(input.sessionId);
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
      if (claimedId) await this.queue.recordFailure(input, claimedId, error);
      console.warn("[Queued input]", error);
    } finally {
      if (claimedId) await this.queue.release(input.sessionId, claimedId);
      this.registry.release(input.sessionId, token);
    }
  }

  cancelAll(): void {
    this.registry.cancelAll();
  }

  cancelSession(sessionId: StartRunInput["sessionId"]): void {
    this.observations.cancelSession(sessionId);
    this.registry.cancelSession(sessionId);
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
    const projection = new RunStreamProjector(
      input.sessionId,
      runId,
      input.selection.model,
      messages,
      profile.connection?.kind === "agent",
      this.conversations,
      event => this.publish(event),
      event => cliTools.accept(event),
    );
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
                const active = this.registry.get(runId);
                const steers = await this.queue.steers(input.sessionId);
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
        if (await projection.accept(event)) break;
      }
      await cliTools.finish();
      if (controller.signal.aborted)
        throw new DOMException("Aborted", "AbortError");
      const assistantMessage: ChatMessage = {
        id: randomUUID(),
        role: "assistant",
        content: projection.content,
        createdAt: new Date().toISOString(),
        thinking: projection.thinking,
        ...(projection.reasoning ? { reasoning: projection.reasoning } : {}),
        metrics: projection.metrics.snapshot(),
        outcome: "completed",
        ...(projection.phase ? { phase: projection.phase } : {}),
      };
      const startMessage = [...messages]
        .reverse()
        .find((message) => message.role === "user");
      if (this.observations.enabled && profile.connection?.kind !== "agent") {
        if (startMessage)
          await this.observations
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
      await this.checkpoints.persistTerminal(input.sessionId, {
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
      const active = this.registry.get(runId);
      if (active) active.acceptingInput = false;
      const hasQueuedInput = await this.queue.hasPending(input.sessionId);
      await this.publishCommitted(
        {
          type: "run.completed",
          sessionId: input.sessionId,
          runId,
          message: assistantMessage,
        },
        () => {
          this.registry.deactivate(runId);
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
      if (failureUsage) projection.metrics.setUsage(failureUsage);
      const partial =
        projection.content || projection.thinking
          ? ({
              id: randomUUID(),
              role: "assistant",
              content: projection.content,
              thinking: projection.thinking,
              createdAt: new Date().toISOString(),
              metrics: projection.metrics.snapshot(),
              outcome: cancelled ? "cancelled" : "failed",
              ...(projection.phase ? { phase: projection.phase } : {}),
            } satisfies ChatMessage)
          : undefined;
      const status = cancelled ? "cancelled" : "failed";
      const terminalError = cancelled
        ? undefined
        : error instanceof Error
          ? error.message
          : String(error);
      await this.checkpoints.persistTerminal(input.sessionId, {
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
      this.registry.deactivate(runId);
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
