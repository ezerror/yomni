import type {
  AgentEvent,
  ChatMessage,
  RunEvent,
  RunId,
  SessionId,
} from "./domain";
import type { ConversationService } from "./conversation-service";
import type { RunEventPublisher } from "./run-event-publisher";
import { estimateTokens, RunMetricsTracker } from "./run-metrics";
import { isWindowsReplacementConflict } from "./atomic-file";
import { RunPersistence } from "./run-persistence";
import { isDeepStrictEqual } from "node:util";
import { HostError } from "./host-error";

type ProjectionStore = Pick<
  ConversationService,
  | "get"
  | "updateRunDraft"
  | "saveToolExecution"
  | "saveContextCheckpoint"
  | "appendToolTurn"
>;

function completedToolResult(message: ChatMessage): boolean {
  if (
    message.role !== "tool" ||
    !message.toolCallId ||
    message.outcome === "failed" ||
    message.outcome === "cancelled" ||
    message.commandOutcome?.approvalDeclined ||
    (message.commandOutcome?.exitCode !== undefined &&
      message.commandOutcome.exitCode !== 0)
  )
    return false;
  if (message.outcome === "completed" || message.images?.length) return true;
  if (!message.content.trim()) return false;
  try {
    const result: unknown = JSON.parse(message.content);
    if (result && typeof result === "object") {
      if ("error" in result || ("isError" in result && result.isError === true))
        return false;
      if ("mcpOutcome" in result && result.mcpOutcome !== "success") return false;
    }
  } catch {
    // A normal tool may return plain text instead of JSON.
  }
  return true;
}

/** Persists run checkpoints and projects live status to the conversation. */
export class RunStreamProjector {
  readonly metrics: RunMetricsTracker;
  private contentValue = "";
  private thinkingValue = "";
  private phaseValue: ChatMessage["phase"];
  private reasoningValue: ChatMessage["reasoning"];
  private blocksValue: ChatMessage["modelBlocks"];
  private readonly activity = new Map<string, ChatMessage>();
  private readonly reasoningStarts = new Map<string, number>();
  private lastMetricsAt = 0;
  private draftConflicts = 0;
  private visibleStep = false;

  constructor(
    private readonly sessionId: SessionId,
    private readonly runId: RunId,
    model: string,
    messages: readonly ChatMessage[],
    private readonly external: boolean,
    private readonly store: ProjectionStore,
    private readonly events: Pick<RunEventPublisher, "publish" | "notify"> &
      Partial<Pick<RunEventPublisher, "flush">>,
    private readonly acceptExternalTool: (
      event: Extract<
        AgentEvent,
        { type: "external-tool" | "external-tool-output" }
      >,
    ) => Promise<void>,
    private readonly persistContextCheckpoint = true,
    private readonly persistence = new RunPersistence(),
  ) {
    this.metrics = new RunMetricsTracker(
      model,
      messages.map((message) => message.content).join("\n"),
    );
  }

  get content(): string {
    return this.contentValue;
  }
  get thinking(): string {
    return this.thinkingValue;
  }
  get phase(): ChatMessage["phase"] {
    return this.phaseValue;
  }
  get reasoning(): ChatMessage["reasoning"] {
    return this.reasoningValue;
  }
  get modelBlocks(): ChatMessage["modelBlocks"] {
    return this.blocksValue;
  }

  get hasVisibleStep(): boolean {
    return this.visibleStep;
  }

  private metricsEvent(): Extract<RunEvent, { type: "run.metrics" }> {
    this.lastMetricsAt = performance.now();
    return {
      type: "run.metrics",
      sessionId: this.sessionId,
      runId: this.runId,
      metrics: this.metrics.snapshot(),
    };
  }

  private async publishMetrics(): Promise<void> {
    const event = this.metricsEvent();
    try {
      await this.store.updateRunDraft(this.sessionId, this.runId, {
        content: this.contentValue,
        thinking: this.thinkingValue,
        metrics: event.metrics,
      });
      if (this.draftConflicts) {
        this.persistence.recovered("run.save.draft", this.draftConflicts + 1);
        this.draftConflicts = 0;
      }
    } catch (error) {
      // The draft is a recoverable streaming cache. Authoritative tool turns and
      // terminal commits still fail normally if they cannot be persisted.
      if (!isWindowsReplacementConflict(error)) {
        this.persistence.failure("run.save.draft", error);
        throw error;
      }
      if (++this.draftConflicts === 1) {
        this.persistence.failure("run.save.draft", error, 1, true);
        console.warn(
          "[Run draft] Windows replacement busy; retaining the previous snapshot and retrying on the next metrics update",
        );
      }
    }
    await this.events.publish(event);
  }

  private async saveActivity(message: ChatMessage): Promise<void> {
    await this.persistence.save("run.save.activity", () =>
      this.store.appendToolTurn(this.sessionId, [message]),
    );
    if (message.content.trim()) this.visibleStep = true;
    this.activity.delete(message.id);
    await this.events.publish({
      type: "run.step.saved",
      preserveDraft: true,
      sessionId: this.sessionId,
      runId: this.runId,
      messages: [message],
    });
  }

  async finishActivity(): Promise<void> {
    for (const message of this.activity.values())
      await this.saveActivity(message);
  }

  private saveResult(message: ChatMessage) {
    return this.persistence.save(
      message.images?.length ? "run.save.result.image" : "run.save.result",
      async (attempt) => {
        if (attempt > 1) {
          // A lost response can mean the result was already recorded. The
          // workflow rejects duplicate results, so verify before writing.
          const current = await this.store.get(this.sessionId);
          const checkpoint = current?.toolExecution;
          const callId = message.toolCallId;
          if (
            !callId ||
            checkpoint?.runId !== this.runId ||
            !checkpoint.dispatched.includes(callId)
          )
            throw new HostError(
              "CONFLICT",
              "run",
              "Tool checkpoint changed",
              false,
            );
          const saved = checkpoint.results.find(
            (item) => item.toolCallId === callId,
          );
          if (saved) {
            if (
              isDeepStrictEqual(
                JSON.parse(JSON.stringify(saved)),
                JSON.parse(JSON.stringify(message)),
              )
            )
              return;
            throw new HostError(
              "CONFLICT",
              "run",
              "Tool result changed",
              false,
            );
          }
        }
        await this.store.saveToolExecution(this.sessionId, this.runId, {
          type: "result",
          message,
        });
      },
    );
  }

  /** Returns true only when the model completed its stream. */
  async accept(event: AgentEvent): Promise<boolean> {
    if (
      event.type === "tool-round-prepared" ||
      event.type === "tool-started" ||
      event.type === "tool-finished" ||
      event.type === "messages" ||
      event.type === "context-compacted" ||
      event.type === "completed"
    )
      await this.events.flush?.(this.sessionId);
    if (
      event.type === "external-tool" ||
      event.type === "external-tool-output"
    ) {
      if (!this.external)
        throw new Error("External tool events require a CLI connection");
      await this.acceptExternalTool(event);
      if (event.type === "external-tool-output") return false;
      if (
        event.status === "completed" &&
        !event.commandOutcome?.approvalDeclined &&
        (event.commandOutcome?.exitCode ?? 0) === 0
      )
        this.visibleStep = true;
    } else if (event.type === "activity-message") {
      const id = `${this.runId}:activity:${event.id}`;
      const previous = this.activity.get(id);
      let reasoning: ChatMessage["reasoning"];
      if (event.kind === "reasoning") {
        const now = performance.now();
        const start = this.reasoningStarts.get(id);
        if (!event.done) {
          if (start === undefined) this.reasoningStarts.set(id, now);
        } else {
          this.reasoningStarts.delete(id);
          if (start !== undefined && event.text) reasoning = {
            durationMs: Math.max(0, now - start),
            tokens: estimateTokens(event.text),
            estimated: true,
          };
        }
      }
      if (!event.text && !previous) return false;
      const message: ChatMessage = {
        id,
        role: "assistant",
        phase: "commentary",
        sourceRunId: this.runId,
        activityOrder: event.order,
        createdAt: previous?.createdAt ?? new Date().toISOString(),
        content: event.kind === "commentary" ? event.text : "",
        ...(event.kind === "reasoning" ? { thinking: event.text } : {}),
        ...(reasoning ? { reasoning } : {}),
      };
      const previousText = previous?.thinking ?? previous?.content ?? "";
      const added = event.text.slice(previousText.length);
      if (added && event.kind === "reasoning") this.metrics.addThinking(added);
      else if (added) this.metrics.addText(added);
      this.activity.set(id, message);
      if (event.done) await this.saveActivity(message);
      else
        await this.events.publish({
          type: "model.activity",
          sessionId: this.sessionId,
          runId: this.runId,
          message,
        });
    } else if (event.type === "context-usage") {
      this.metrics.setContext(
        {
          inputTokens: event.inputTokens,
          ...(event.breakdown ? { breakdown: event.breakdown } : {}),
          inputBudget: event.inputBudget,
          ...(event.usage ? { usage: event.usage } : {}),
        },
        event.phase === "start",
      );
      if (event.phase === "start") {
        this.metrics.resetThinking();
        // The model request follows this estimate. Display it immediately and
        // persist it with the next streaming checkpoint or terminal reply.
        this.events.notify(this.metricsEvent());
        return false;
      }
      await this.publishMetrics();
    } else if (event.type === "tool-round-prepared") {
      if (!event.preserveDraft) this.clearDraft();
      await this.store.saveToolExecution(this.sessionId, this.runId, {
        type: "prepared",
        assistant: event.assistant,
      });
    } else if (event.type === "context-compacting") {
      await this.events.publish({
        type: "run.compaction",
        state: "running",
        sessionId: this.sessionId,
        runId: this.runId,
      });
    } else if (event.type === "context-compacted") {
      if (this.persistContextCheckpoint)
        await this.store.saveContextCheckpoint(
          this.sessionId,
          event.checkpoint,
        );
      await this.events.publish({
        type: "run.compaction",
        state: "completed",
        sessionId: this.sessionId,
        runId: this.runId,
      });
      console.info("[AgentLoop]", {
        runId: this.runId,
        phase: "context-compacted",
        throughMessageId: event.checkpoint.throughMessageId,
      });
    } else if (event.type === "messages") {
      await this.persistence.save(
        event.messages.some((message) => message.images?.length)
          ? "run.save.turn.image"
          : "run.save.turn",
        () => this.store.appendToolTurn(this.sessionId, event.messages),
      );
      if (
        event.messages.some((message) =>
          message.role === "assistant"
            ? !!message.content.trim()
            : completedToolResult(message),
        )
      )
        this.visibleStep = true;
      if (!event.preserveDraft) this.clearDraft();
      await this.events.publish({
        type: "run.step.saved",
        ...(event.preserveDraft ? { preserveDraft: true } : {}),
        messages: event.messages,
        sessionId: this.sessionId,
        runId: this.runId,
      });
    } else if (event.type === "tool-finished") {
      await this.saveResult(event.message);
      if (completedToolResult(event.message)) this.visibleStep = true;
      await this.events.publish({
        type: "tool.finished",
        message: event.message,
        sessionId: this.sessionId,
        runId: this.runId,
      });
    } else if (event.type === "tool-started") {
      await this.store.saveToolExecution(this.sessionId, this.runId, {
        type: "dispatched",
        callId: event.call.id,
      });
      await this.events.publish({
        type: "tool.started",
        sessionId: this.sessionId,
        runId: this.runId,
        name: event.call.name,
        call: { ...event.call, executionOrigin: "yomni-plugin" },
      });
    } else if (event.type === "tool-input-delta") {
      await this.events.publish({
        type: "tool.input.delta",
        sessionId: this.sessionId,
        runId: this.runId,
        toolCallId: event.id,
        name: event.name,
        deltaLength: event.delta.length,
        ...(event.reset ? { reset: true } : {}),
        ...(event.preview ? { preview: event.preview } : {}),
      });
      return false;
    } else if (event.type === "model-blocks") {
      this.blocksValue = structuredClone(event.blocks);
    } else if (event.type === "message-phase") {
      this.phaseValue = event.phase;
      await this.events.publish({
        type: "model.message.phase",
        phase: event.phase,
        sessionId: this.sessionId,
        runId: this.runId,
      });
    } else if (event.type === "text-delta") {
      this.contentValue += event.text;
      this.metrics.addText(event.text);
      await this.events.publish({
        type: "model.text.delta",
        sessionId: this.sessionId,
        runId: this.runId,
        delta: event.text,
      });
    } else if (event.type === "thinking-delta") {
      this.thinkingValue += event.text;
      this.metrics.addThinking(event.text);
      await this.events.publish({
        type: "model.thinking.delta",
        sessionId: this.sessionId,
        runId: this.runId,
        delta: event.text,
      });
    } else if (event.type === "completed") {
      this.reasoningValue = event.reasoning;
      this.metrics.setUsage(event.usage);
      return true;
    }
    if (performance.now() - this.lastMetricsAt >= 250)
      await this.publishMetrics();
    return false;
  }

  private clearDraft(): void {
    this.blocksValue = undefined;
    this.phaseValue = undefined;
    this.contentValue = "";
    this.thinkingValue = "";
  }
}
