import { isRemotePath } from "@modera/plugin-sdk/workspace-path";
import { attachmentsFromChanges } from "../../shared/plugin-message-attachments";
import { randomUUID } from "node:crypto";
import {
  ModelLimitError,
  ModelStreamInterruptedError,
  type ChatMessage,
  type RunId,
  type StartRunInput,
} from "@modera/contracts";
import { CliToolProjection } from "../connections/tool-projection";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";
import type { RunAgentResolver } from "./run-agent-resolver";
import { TerminalPersistenceError } from "./run-checkpoint-service";
import type { RunEventPublisher } from "./run-event-publisher";
import type { RunObservationService } from "./run-observation-service";
import type { RunRegistry } from "./run-registry";
import { RunStreamProjector } from "./run-stream-projector";
import { selectRunContext } from "./run-context";
import { goalCompletionSignal } from "./execution-mode";
import type { RunTerminalCommitter } from "./run-terminal-committer";
import type { SessionInputQueue } from "./session-input-queue";
import { isWorkspaceDisconnected } from "../infrastructure/optional-remote-operations";
import { recordRunStartTiming } from "./run-start-timing";

type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;

/** Owns one model/agent execution and its durable terminal transition. */
export class RunExecutionService {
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
    >,
    private readonly events: Pick<RunEventPublisher, "publish">,
    private readonly agentResolver: Pick<RunAgentResolver, "resolve"> &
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
    ) => Promise<import("@modera/contracts").Conversation["goal"]>,
    private readonly continueGoal: (
      input: StartRunInput,
      runId: RunId,
      goal: import("@modera/contracts").Conversation["goal"],
    ) => Promise<void>,
    private readonly observeRunEnabled: boolean,
    private readonly beginChanges?: import("@modera/contracts").BeginRunChanges,
    private readonly delegation?: import("./delegation-service").DelegationService,
  ) {}

  async execute(
    input: StartRunInput,
    runId: RunId,
    messages: readonly ChatMessage[],
    profile: ResolvedProfile,
    controller: AbortController,
    workspacePath?: string,
  ): Promise<void> {
    const executionAt = performance.now();
    recordRunStartTiming({
      phase: "execution.enter",
      sessionId: input.sessionId,
      runId,
    });
    const context = selectRunContext(messages);
    const cliTools = new CliToolProjection(
      input.sessionId,
      runId,
      async (messages) => {
        await this.conversations.appendToolTurn(input.sessionId, messages);
      },
      (event) => this.events.publish(event),
    );
    const projection = new RunStreamProjector(
      input.sessionId,
      runId,
      input.selection.model,
      context.messages,
      profile.connection?.kind === "agent",
      this.conversations,
      (event) => this.events.publish(event),
      (event) => cliTools.accept(event),
      !context.compiled,
    );
    let changes:
      | Awaited<ReturnType<import("@modera/contracts").BeginRunChanges>>
      | undefined;
    const lazyCapture =
      isRemotePath(workspacePath) && profile.connection?.kind !== "agent";
    let captureStarted = false;
    const captureController = new AbortController();
    const finishChanges = () =>
      isWorkspaceDisconnected(workspacePath) ? [] : (changes?.finish() ?? []);
    const requiresCapture = (call: import("@modera/contracts").ToolCall) => {
      const context = {
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId,
        signal: controller.signal,
        ...(workspacePath ? { workspacePath } : {}),
      };
      return (
        this.agentResolver.requiresWorkspaceCapture?.(
          call.name,
          context,
          call.input,
        ) ??
        !this.agentResolver.isReadOnlyTool?.(call.name, context, call.input)
      );
    };
    try {
      const beginCapture = async () => {
        if (isWorkspaceDisconnected(workspacePath)) return undefined;
        captureStarted = true;
        return this.beginChanges?.({
          projectId: input.projectId,
          sessionId: input.sessionId,
          runId,
          ...(workspacePath ? { workspacePath } : {}),
          signal: AbortSignal.any([
            controller.signal,
            captureController.signal,
          ]),
        });
      };
      // Read-only remote turns must not scan/download the workspace. Capture
      // once at the first potentially mutating tool, before it can execute.
      if (!lazyCapture) {
        const captureAt = performance.now();
        changes = await beginCapture();
        recordRunStartTiming({
          phase: "execution.change.baseline",
          sessionId: input.sessionId,
          runId,
          elapsedMs: Math.round(performance.now() - captureAt),
          detail: this.beginChanges ? "provider enabled" : "no provider",
        });
      }
      const statusAt = performance.now();
      await this.conversations.updateRun(input.sessionId, runId, {
        status: "running",
        updatedAt: new Date().toISOString(),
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
      const conversation = await this.conversations.get(input.sessionId);
      const delegate = conversation?.delegateExecution;
      const independent =
        !!conversation?.scheduledSource && !conversation.delegationSource;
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
          if (finishing && active && !steers.length && !reports.length)
            active.acceptingInput = false;
          return [...steers, ...reports];
        },
        delegate && this.delegation
          ? {
              execution: delegate,
              independent,
              executor: this.delegation.scopedExecutor(
                delegate,
                {
                  projectId: input.projectId,
                  sessionId: input.sessionId,
                  runId,
                  signal: controller.signal,
                  ...(workspacePath ? { workspacePath } : {}),
                },
                independent,
              ),
            }
          : undefined,
        context.messages,
      );
      const checkpoint = (await this.conversations.get(input.sessionId))
        ?.contextCheckpoint;
      for await (const event of loop.run({
        ...(input.workspaceGuard
          ? { workspaceGuard: input.workspaceGuard }
          : {}),
        ...(checkpoint && !context.compiled
          ? { contextCheckpoint: checkpoint }
          : {}),
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId,
        messages: context.messages,
        tools: [],
        ...(workspacePath ? { workspacePath } : {}),
        signal: controller.signal,
      })) {
        if (await projection.accept(event)) break;
        if (
          event.type === "tool-started" &&
          lazyCapture &&
          !captureStarted &&
          requiresCapture(event.call)
        ) {
          changes = await beginCapture();
          controller.signal.throwIfAborted();
        }
        const active = this.registry.get(runId);
        if (
          active &&
          event.type === "tool-started" &&
          this.delegation?.isInteraction(event.call.name, {
            projectId: input.projectId,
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
      await cliTools.finish();
      if (controller.signal.aborted)
        throw new DOMException("Aborted", "AbortError");
      const hasGoalMarker =
        input.executionMode === "goal" &&
        projection.content.trimEnd().endsWith("[[MODERA_GOAL_COMPLETE]]");
      const goalComplete =
        input.executionMode === "goal" &&
        goalCompletionSignal(projection.content);
      const completedChanges = changes ? await finishChanges() : undefined;
      const assistantMessage: ChatMessage = {
        id: randomUUID(),
        role: "assistant",
        content: hasGoalMarker
          ? projection.content
              .trimEnd()
              .slice(0, -"[[MODERA_GOAL_COMPLETE]]".length)
              .trimEnd()
          : projection.content,
        createdAt: new Date().toISOString(),
        thinking: projection.thinking,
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
      const startMessage = [...messages]
        .reverse()
        .find(
          (message) => message.role === "user" && !message.delegationReport,
        );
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
      await this.terminal.complete(
        {
          sessionId: input.sessionId,
          projectId: input.projectId,
          runId,
          message: assistantMessage,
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
            void this.continueQueue(input).then(() =>
              this.continueGoal(input, runId, goal),
            );
          };
        },
      );
    } catch (error) {
      this.delegation?.finishParent(runId);
      // Preserve an uncertain terminal identity; do not reinterpret it as a model failure.
      if (error instanceof TerminalPersistenceError) throw error;
      await cliTools.finish();
      const abortReason = controller.signal.reason;
      const timedOut =
        abortReason instanceof Error &&
        abortReason.name === "SubagentDurationLimitError";
      const cancelled =
        !timedOut &&
        (controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError"));
      const failureUsage =
        error instanceof ModelStreamInterruptedError
          ? error.usage
          : error instanceof ModelLimitError
            ? error.recovery?.usage
            : undefined;
      if (failureUsage) projection.metrics.setUsage(failureUsage);
      const changeSummaries = changes ? await finishChanges() : undefined;
      const partial =
        projection.content || projection.thinking || changeSummaries?.length
          ? ({
              id: randomUUID(),
              role: "assistant",
              content: projection.content,
              thinking: projection.thinking,
              createdAt: new Date().toISOString(),
              metrics: projection.metrics.snapshot(),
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
          : error instanceof Error
            ? error.message
            : String(error);
      await this.terminal.stop({
        sessionId: input.sessionId,
        projectId: input.projectId,
        runId,
        status: cancelled ? "cancelled" : "failed",
        ...(partial ? { message: partial } : {}),
        ...(terminalError ? { error: terminalError } : {}),
      });
      if (input.executionMode === "goal")
        await this.conversations
          .update(input.sessionId, { goalAction: "pause" })
          .catch((error) => console.warn("[Goal pause]", error));
    } finally {
      captureController.abort();
      this.delegation?.finishParent(runId);
      this.delegation?.settled(input.sessionId);
      changes?.dispose();
      this.registry.deactivate(runId);
    }
  }
}
