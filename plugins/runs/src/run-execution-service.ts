import { officeDelivery, officeInput } from "./office-delivery";
import { attachmentsFromChanges } from "./plugin-message-attachments";
import { randomUUID } from "node:crypto";
import {
  ModelLimitError,
  ModelResponseRefusedError,
  ModelStreamInterruptedError,
  type ChatMessage,
  type RunId,
  type StartRunInput,
} from "./domain";
import { CliToolProjection } from "./tool-projection";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";
import type { RunAgentResolver } from "./run-agent-resolver";
import { TerminalPersistenceError } from "./run-checkpoint-service";
import type { RunEventPublisher } from "./run-event-publisher";
import { CommittedRunJournalError } from "./run-event-publisher";
import type { RunObservationService } from "./run-observation-service";
import type { RunRegistry } from "./run-registry";
import { RunStreamProjector } from "./run-stream-projector";
import { RunPersistence, RunStepPersistenceError } from "./run-persistence";
import type { RunAttachmentPort } from "./run-attachment-port";
import { storeCliToolImages } from "./cli-tool-images";
import { cancellationReceiptId, selectRunContext } from "./run-context";
import { goalCompletionSignal } from "./execution-mode";
import type { ConversationNaming } from "./conversation-naming";
import type { RunTerminalCommitter } from "./run-terminal-committer";
import type { SessionInputQueue } from "./session-input-queue";
import { isWorkspaceDisconnected } from "./workspace-availability";
import { recordRunStartTiming } from "./run-start-timing";
import {
  NoVisibleModelResponseError,
  runFailureMessage,
} from "./run-failure-message";
import type { RunSessionSnapshot } from "@yomni/contracts/run-state";
import type { RunToolExecutors } from "./run-tool-executors";
import {
  ParkedToolWaitUnavailable,
  restoreParkedToolTurn,
  TOOL_WAIT_RECOVERY_ERROR,
} from "./parked-tool-turn";

type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;
export interface RunToolWaitRecovery {
  readonly state: RunSessionSnapshot;
  readonly lookup: () => Promise<RunSessionSnapshot | null>;
  readonly tools: RunToolExecutors | undefined;
}

/** Owns one model/agent execution and its durable terminal transition. */
export class RunExecutionService {
  preserveWaitOnShutdown?: (
    sessionId: StartRunInput["sessionId"],
    signal: AbortSignal,
  ) => Promise<boolean>;
  private readonly cleanupFailures: unknown[] = [];
  assertCleaned(): void {
    if (this.cleanupFailures.length)
      throw new AggregateError(
        [...this.cleanupFailures],
        "Some settled run resources could not be released",
      );
  }
  constructor(
    private readonly conversations: Pick<
      ConversationService,
      | "appendToolTurn"
      | "updateRun"
      | "get"
      | "updateRunDraft"
      | "saveToolExecution"
      | "saveContextCheckpoint"
      | "update"
      | "closeInput"
    >,
    private readonly events: Pick<RunEventPublisher, "publish" | "notify">,
    private readonly agentResolver: Pick<
      RunAgentResolver,
      "resolve" | "prepareTools" | "closeTools"
    > &
      Partial<
        Pick<RunAgentResolver, "isReadOnlyTool" | "requiresWorkspaceCapture">
      >,
    private readonly queue: Pick<SessionInputQueue, "steers">,
    private readonly observations: Pick<
      RunObservationService,
      "enabled" | "enqueue"
    >,
    private readonly terminal: Pick<RunTerminalCommitter, "complete" | "stop">,
    private readonly registry: Pick<RunRegistry, "get" | "deactivate">,
    private readonly continueQueue: (input: StartRunInput) => Promise<void>,
    private readonly settleGoal: (
      input: StartRunInput,
      runId: RunId,
      complete: boolean,
    ) => Promise<import("./domain").Conversation["goal"]>,
    private readonly continueGoal: (
      input: StartRunInput,
      runId: RunId,
      goal: import("./domain").Conversation["goal"],
    ) => Promise<void>,
    private readonly observeRunEnabled: boolean,
    private readonly beginChanges?: import("./domain").BeginRunChanges,
    private readonly delegation?: import("./delegation-service").DelegationService,
    private readonly naming?: ConversationNaming,
    private readonly persistence = new RunPersistence(),
    private readonly uploadImages?: RunAttachmentPort["uploadMany"],
  ) {}

  async execute(
    input: StartRunInput,
    runId: RunId,
    messages: readonly ChatMessage[],
    profile: ResolvedProfile,
    controller: AbortController,
    workspacePath?: string,
    recovery?: RunToolWaitRecovery,
  ): Promise<void> {
    const executionAt = performance.now();
    let naming: ReturnType<ConversationNaming["start"]>;
    recordRunStartTiming({
      phase: "execution.enter",
      sessionId: input.sessionId,
      runId,
    });
    let context = selectRunContext(messages);
    const cliTools = new CliToolProjection(
      input.sessionId,
      runId,
      (messages) =>
        this.persistence.save(
          messages.some((message) => message.images?.length || message.attachments?.length)
            ? "run.save.turn.image"
            : "run.save.turn",
          () => this.conversations.appendToolTurn(input.sessionId, messages),
        ),
      (event) => this.events.publish(event),
      (images) => storeCliToolImages(images, this.uploadImages, this.persistence),
    );
    const projection = new RunStreamProjector(
      input.sessionId,
      runId,
      input.selection.model,
      context.messages,
      // Selected harness streams authorize native tool events at their service boundary.
      profile.connection?.kind === "agent" || Boolean(input.selection.harness),
      this.conversations,
      this.events,
      (event) => cliTools.accept(event),
      !context.compiled,
      this.persistence,
    );
    const toolProgressAt = new Map<string, number>();
    const toolContext = {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      sessionId: input.sessionId,
      runId,
      signal: controller.signal,
      ...(workspacePath ? { workspacePath } : {}),
    };
    let changes:
      | Awaited<ReturnType<import("./domain").BeginRunChanges>>
      | undefined;
    const captureController = new AbortController();
    // Change summaries are supplemental. A failed capture must not discard
    // a completed reply or prevent the original failure from being saved.
    const finishChanges = async () => {
      try {
        if (isWorkspaceDisconnected(workspacePath)) return [];
        return (await changes?.finish()) ?? [];
      } catch (error) {
        this.persistence.failure("run.changes.finish", error);
        return [];
      }
    };
    let completedChanges: Awaited<ReturnType<typeof finishChanges>> | undefined;
    try {
      controller.signal.throwIfAborted();
      const captureChanges = async () => {
        if (isWorkspaceDisconnected(workspacePath)) return;
        const captureAt = performance.now();
        changes = await this.beginChanges?.({
          ...(input.projectId ? { projectId: input.projectId } : {}),
          sessionId: input.sessionId,
          runId,
          ...(workspacePath ? { workspacePath } : {}),
          signal: AbortSignal.any([
            controller.signal,
            captureController.signal,
          ]),
        });
        recordRunStartTiming({
          phase: "execution.change.subscribe",
          sessionId: input.sessionId,
          runId,
          elapsedMs: Math.round(performance.now() - captureAt),
          detail: this.beginChanges ? "provider enabled" : "no provider",
        });
      };
      const publishStart = async () => {
        const statusAt = performance.now();
        const activation = {
          status: "running" as const,
          ...(input.submissionId ? { submissionId: input.submissionId } : {}),
          updatedAt: new Date().toISOString(),
        };
        await this.persistence.save("run.save.activation", async attempt => {
          if (attempt > 1) {
            // A lost acknowledgement may follow a successful write. Never
            // revive a stopped turn or replay any model, tool or hook here.
            controller.signal.throwIfAborted();
            const current = await this.conversations.get(input.sessionId);
            controller.signal.throwIfAborted();
            const saved = current?.run;
            if (!current || current.deletedAt || !saved || saved.runId !== runId)
              throw new Error("The starting turn is no longer available.");
            if (saved.status === "running" && saved.submissionId === activation.submissionId) return;
            if (saved.status !== "starting") throw new Error("The starting turn changed.");
          }
          await this.conversations.updateRun(input.sessionId, runId, activation);
        });
        recordRunStartTiming({
          phase: "execution.status.saved",
          sessionId: input.sessionId,
          runId,
          elapsedMs: Math.round(performance.now() - statusAt),
        });
        await this.events.publish({
          type: "run.started",
          sessionId: input.sessionId,
          runId,
        });
        recordRunStartTiming({
          phase: "execution.started.published",
          sessionId: input.sessionId,
          runId,
          elapsedMs: Math.round(performance.now() - executionAt),
        });
      };
      // Open the tool scope and register change capture while saving the run.
      // Wait for every setup to settle so cleanup owns every acquired resource.
      const toolWait = recovery?.state.data.toolWait;
      if (recovery && !toolWait) throw new ParkedToolWaitUnavailable();
      const startup = await Promise.allSettled([
        captureChanges(),
        recovery ? Promise.resolve() : publishStart(),
        this.agentResolver.prepareTools(
          toolContext,
          toolWait?.decision ? undefined : toolWait,
        ),
      ]);
      for (const result of startup)
        if (result.status === "rejected") {
          if (recovery) throw new ParkedToolWaitUnavailable(result.reason);
          throw result.reason;
        }
      controller.signal.throwIfAborted();
      if (recovery && toolWait) {
        const active = this.registry.get(runId);
        if (!toolWait.decision && active)
          (active.waitingForInput ??= new Set()).add(toolWait.callId);
        try {
          const restored = await restoreParkedToolTurn(
            recovery.state,
            toolContext,
            recovery.lookup,
            recovery.tools,
            projection,
          );
          messages = [...messages, ...restored];
          context = selectRunContext(messages);
        } finally {
          active?.waitingForInput?.delete(toolWait.callId);
        }
      }
      const conversation = await this.conversations.get(input.sessionId);
      const turnBinding = this.registry.get(runId)?.turnBinding;
      if (input.turnExecutor && (!turnBinding || !this.delegation))
        throw new Error("The selected assistant is unavailable. Select it again.");
      const binding = turnBinding ?? conversation?.executionBinding;
      const primary = !!binding;
      const delegate = binding?.execution ?? conversation?.delegateExecution;
      const independent =
        !!conversation?.scheduledSource && !conversation.delegationSource;
      const organizationControlOwner =
        conversation && delegate
          ? await this.delegation?.organizationControlOwner(conversation)
          : undefined;
      const loop = await this.agentResolver.resolve(
        profile,
        input,
        runId,
        async (finishing) => {
          const active = this.registry.get(runId);
          const steers = await this.queue.steers(input.sessionId);
          const reports =
            (await this.delegation?.takeReports(
              input.sessionId,
              runId,
              finishing && !steers.length,
              controller.signal,
              async (waiting) => {
                await this.events.publish({
                  type: "run.delegation.wait",
                  waiting,
                  sessionId: input.sessionId,
                  runId,
                });
              },
            )) ?? [];
          if (finishing && active && !steers.length && !reports.length) {
            active.acceptingInput = false;
            await this.conversations.closeInput(input.sessionId, runId);
          }
          return [...steers, ...reports];
        },
        delegate && this.delegation
          ? {
              execution: delegate,
              independent,
              primary,
              manager: !primary && !!organizationControlOwner,
              team: binding?.kind === "team",
              executor: this.delegation.scopedExecutor(
                delegate,
                {
                  ...(input.projectId ? { projectId: input.projectId } : {}),
                  sessionId: input.sessionId,
                  runId,
                  signal: controller.signal,
                  ...(workspacePath ? { workspacePath } : {}),
                },
                independent,
                primary,
                organizationControlOwner,
              ),
            }
          : undefined,
      );
      const checkpoint = conversation?.contextCheckpoint;
      if (!recovery && conversation)
        naming = this.naming?.start(conversation, input, profile, controller.signal);
      let streamCompleted = false;
      for await (const event of loop.run({
        reportToolProgress: async (toolCallId, message) => {
          if (controller.signal.aborted) return;
          const now = performance.now();
          if (now - (toolProgressAt.get(toolCallId) ?? -Infinity) < 250) return;
          toolProgressAt.set(toolCallId, now);
          await this.events.publish({
            type: "tool.progress",
            sessionId: input.sessionId,
            runId,
            toolCallId,
            message: message.slice(0, 160),
          });
        },
        ...(input.workspaceGuard
          ? { workspaceGuard: input.workspaceGuard }
          : {}),
        ...(checkpoint && !context.compiled
          ? { contextCheckpoint: checkpoint }
          : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        sessionId: input.sessionId,
        runId,
        messages: conversation?.workMode === "office" ? officeInput(context.messages) : context.messages,
        tools: [],
        ...(workspacePath ? { workspacePath } : {}),
        signal: controller.signal,
      })) {
        if (event.type === "session-title") {
          naming?.accept(event.title);
          continue;
        }
        if (await projection.accept(event)) {
          streamCompleted = true;
          break;
        }
        if (event.type === "tool-finished" && event.message.toolCallId)
          toolProgressAt.delete(event.message.toolCallId);
        const active = this.registry.get(runId);
        if (
          active &&
          event.type === "tool-started" &&
          this.delegation?.isInteraction(event.call.name, {
            ...(input.projectId ? { projectId: input.projectId } : {}),
            sessionId: input.sessionId,
            runId,
            signal: controller.signal,
            ...(workspacePath ? { workspacePath } : {}),
          })
        ) {
          (active.waitingForInput ??= new Set()).add(event.call.id);
          await this.events.publish({
            type: "run.input.wait",
            waiting: true,
            toolCallId: event.call.id,
            sessionId: input.sessionId,
            runId,
          });
        } else if (
          active &&
          event.type === "tool-finished" &&
          event.message.toolCallId &&
          active.waitingForInput?.delete(event.message.toolCallId)
        ) {
          await this.events.publish({
            type: "run.input.wait",
            waiting: false,
            toolCallId: event.message.toolCallId,
            sessionId: input.sessionId,
            runId,
          });
        }
      }
      if (streamCompleted) naming?.finish();
      await projection.finishActivity();
      if (controller.signal.aborted)
        throw new DOMException("Aborted", "AbortError");
      await cliTools.finish("failed");
      const hasGoalMarker =
        input.executionMode === "goal" &&
        projection.content.trimEnd().endsWith("[[YOMNI_GOAL_COMPLETE]]");
      const goalComplete =
        input.executionMode === "goal" &&
        goalCompletionSignal(projection.content);
      completedChanges = changes ? await finishChanges() : undefined;
      if (
        streamCompleted &&
        profile.connection?.kind !== "agent" &&
        !profile.harnesses?.some(
          (route) => route.id === input.selection.harness && route.protocol,
        ) &&
        !projection.content.trim() &&
        !projection.hasVisibleStep &&
        !completedChanges?.length
      )
        throw new NoVisibleModelResponseError();
      const finalText = hasGoalMarker
        ? projection.content.trimEnd().slice(0, -"[[YOMNI_GOAL_COMPLETE]]".length).trimEnd()
        : projection.content;
      const assistantMessage: ChatMessage = {
        id: randomUUID(),
        sourceRunId: runId,
        role: "assistant",
        ...(conversation?.workMode === "office"
          ? officeDelivery(finalText, workspacePath)
          : { content: finalText }),
        createdAt: new Date().toISOString(),
        thinking: projection.thinking,
        ...(projection.modelBlocks
          ? { modelBlocks: projection.modelBlocks }
          : {}),
        ...(projection.reasoning ? { reasoning: projection.reasoning } : {}),
        metrics: projection.metrics.snapshot(),
        outcome: "completed",
        ...(completedChanges
          ? {
              changes: completedChanges,
              uiAttachments: attachmentsFromChanges(completedChanges),
            }
          : {}),
        ...(projection.phase ? { phase: projection.phase } : {}),
      };
      const startMessage = input.resumeRunId
        ? undefined
        : [...messages].reverse().find(
            (message) => message.role === "user" && !message.delegationReport,
          );
      if (this.observations.enabled && profile.connection?.kind !== "agent") {
        if (startMessage)
          await this.observations
            .enqueue({
              ...(input.projectId ? { projectId: input.projectId } : {}),
              sessionId: input.sessionId,
              runId,
              startMessageId: startMessage.id,
              endMessageId: assistantMessage.id,
              selection: input.selection,
            })
            .catch((error) => console.warn("[Observation enqueue]", error));
      }
      await this.terminal.complete(
        {
          sessionId: input.sessionId,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          runId,
          message: assistantMessage,
          ...(workspacePath ? { workspacePath } : {}),
          ...(this.observeRunEnabled &&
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
        },
        async () => {
          const active = this.registry.get(runId);
          if (active) active.acceptingInput = false;
          const goal = await this.settleGoal(input, runId, goalComplete);
          return () => {
            this.registry.deactivate(runId);
            // A follow-up owns a different turn, even with identical text.
            // Only the original send may acknowledge its caller's receipt.
            const { submissionId: _receipt, ...next } = input;
            void this.continueQueue(next).then(() =>
              this.continueGoal(next, runId, goal),
            );
          };
        },
      );
    } catch (error) {
      if (await this.preserveWaitOnShutdown?.(input.sessionId, controller.signal))
        return;
      if (error instanceof ParkedToolWaitUnavailable && !controller.signal.aborted) {
        await this.conversations.updateRun(input.sessionId, runId, {
          status: "interrupted",
          error: TOOL_WAIT_RECOVERY_ERROR,
          updatedAt: new Date().toISOString(),
        });
        this.events.notify({
          type: "run.failed",
          sessionId: input.sessionId,
          runId,
          message: TOOL_WAIT_RECOVERY_ERROR,
          interrupted: true,
        });
        return;
      }
      // Preserve an uncertain terminal identity; do not reinterpret it as a model failure.
      if (
        error instanceof TerminalPersistenceError ||
        error instanceof CommittedRunJournalError
      )
        throw error;
      const abortReason = controller.signal.reason;
      const timedOut =
        abortReason instanceof Error &&
        abortReason.name === "SubagentDurationLimitError";
      const cancelled =
        !timedOut &&
        (controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError"));
      const stepFailed = error instanceof RunStepPersistenceError;
      if (!cancelled && !stepFailed)
        this.persistence.failure("run.execution", error);
      const loadDelegationReports = cancelled
        ? this.delegation?.completedReportsOnStop(runId)
        : undefined;
      this.delegation?.finishParent(runId);
      const failureUsage =
        error instanceof ModelStreamInterruptedError ||
        error instanceof ModelResponseRefusedError
          ? error.usage
          : error instanceof ModelLimitError
            ? error.recovery?.usage
            : undefined;
      if (failureUsage) projection.metrics.setUsage(failureUsage);
      const metrics = projection.metrics.snapshot();
      const createdAt = new Date().toISOString();
      // Do not replace an unconfirmed CLI result with a synthetic failed
      // result, or start a second retry loop for the same activity.
      if (!stepFailed) {
        await projection.finishActivity();
        await cliTools.finish(cancelled ? "cancelled" : "failed");
      }
      const changeSummaries =
        completedChanges ?? (changes ? await finishChanges() : undefined);
      const hasPartial = !!(
        projection.content || projection.thinking || changeSummaries?.length
      );
      // Keep terminal timing even if all visible activity was already saved as steps.
      const partial =
        hasPartial ||
        cancelled ||
        error instanceof NoVisibleModelResponseError ||
        error instanceof ModelResponseRefusedError
          ? ({
              id:
                cancelled && !hasPartial ? cancellationReceiptId(runId) : randomUUID(),
              sourceRunId: runId,
              role: "assistant",
              content: projection.content,
              thinking: projection.thinking,
              createdAt,
              metrics,
              outcome: cancelled ? "cancelled" : "failed",
              ...(changeSummaries
                ? {
                    changes: changeSummaries,
                    uiAttachments: attachmentsFromChanges(changeSummaries),
                  }
                : {}),
              ...(projection.phase ? { phase: projection.phase } : {}),
            } satisfies ChatMessage)
          : undefined;
      const terminalError = cancelled
        ? undefined
        : timedOut
          ? abortReason.message
          : runFailureMessage(error);
      await this.terminal.stop({
        sessionId: input.sessionId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        runId,
        status: cancelled ? "cancelled" : "failed",
        ...(workspacePath ? { workspacePath } : {}),
        ...(partial ? { message: partial } : {}),
        ...(terminalError ? { error: terminalError } : {}),
        ...(loadDelegationReports ? { loadDelegationReports } : {}),
      });
      if (input.executionMode === "goal")
        await this.conversations
          .update(input.sessionId, { goalAction: "pause" })
          .catch((error) => console.warn("[Goal pause]", error));
    } finally {
      naming?.dispose();
      captureController.abort();
      this.delegation?.finishParent(runId);
      this.delegation?.settled(input.sessionId);
      try {
        const cleanups = await Promise.allSettled([
          Promise.resolve().then(() => changes?.dispose()),
          this.agentResolver.closeTools(toolContext),
        ]);
        for (const result of cleanups)
          if (result.status === "rejected")
            this.cleanupFailures.push(result.reason);
      } finally {
        this.registry.deactivate(runId);
      }
    }
  }
}
