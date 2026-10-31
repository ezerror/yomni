import type {
  AgentEvent,
  ChatMessage,
  RunEvent,
  RunId,
  SessionId,
} from "@anypal/contracts";
import type { ConversationService } from "./conversation-service";
import { RunMetricsTracker } from "./run-metrics";
import { isWindowsReplacementConflict } from "../infrastructure/atomic-file";

type ProjectionStore = Pick<
  ConversationService,
  | "updateRunDraft"
  | "saveToolExecution"
  | "saveContextCheckpoint"
  | "appendToolTurn"
>;

/** Persists each stream event before the Agent requests the next one. */
export class RunStreamProjector {
  readonly metrics: RunMetricsTracker;
  private contentValue = "";
  private thinkingValue = "";
  private phaseValue: ChatMessage["phase"];
  private reasoningValue: ChatMessage["reasoning"];
  private blocksValue: ChatMessage["modelBlocks"];
  private lastMetricsAt = 0;
  private warnedDraftConflict = false;

  constructor(
    private readonly sessionId: SessionId,
    private readonly runId: RunId,
    model: string,
    messages: readonly ChatMessage[],
    private readonly external: boolean,
    private readonly store: ProjectionStore,
    private readonly publish: (event: RunEvent) => Promise<void>,
    private readonly acceptExternalTool: (
      event: Extract<AgentEvent, { type: "external-tool" }>,
    ) => Promise<void>,
    private readonly persistContextCheckpoint = true,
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

  private async publishMetrics(): Promise<void> {
    this.lastMetricsAt = performance.now();
    const metrics = this.metrics.snapshot();
    try {
      await this.store.updateRunDraft(this.sessionId, this.runId, {
        content: this.contentValue,
        thinking: this.thinkingValue,
        metrics,
      });
    } catch (error) {
      // The draft is a recoverable streaming cache. Authoritative tool turns and
      // terminal commits still fail normally if they cannot be persisted.
      if (!isWindowsReplacementConflict(error)) throw error;
      if (!this.warnedDraftConflict) {
        this.warnedDraftConflict = true;
        console.warn(
          "[Run draft] Windows replacement busy; retaining the previous snapshot and retrying on the next metrics update",
          error,
        );
      }
    }
    await this.publish({
      type: "run.metrics",
      sessionId: this.sessionId,
      runId: this.runId,
      metrics,
    });
  }

  /** Returns true only when the model completed its stream. */
  async accept(event: AgentEvent): Promise<boolean> {
    if (event.type === "external-tool") {
      if (!this.external)
        throw new Error("External tool events require a CLI connection");
      await this.acceptExternalTool(event);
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
      if (event.phase === "start") this.metrics.resetThinking();
      await this.publishMetrics();
    } else if (event.type === "tool-round-prepared") {
      this.blocksValue = undefined;
      this.phaseValue = undefined;
      this.contentValue = "";
      this.thinkingValue = "";
      await this.store.saveToolExecution(this.sessionId, this.runId, {
        type: "prepared",
        assistant: event.assistant,
      });
    } else if (event.type === "context-compacting") {
      await this.publish({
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
      await this.publish({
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
      this.blocksValue = undefined;
      this.phaseValue = undefined;
      await this.store.appendToolTurn(this.sessionId, event.messages);
      this.contentValue = "";
      this.thinkingValue = "";
      await this.publish({
        type: "run.step.saved",
        messages: event.messages,
        sessionId: this.sessionId,
        runId: this.runId,
      });
    } else if (event.type === "tool-finished") {
      await this.store.saveToolExecution(this.sessionId, this.runId, {
        type: "result",
        message: event.message,
      });
      await this.publish({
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
      await this.publish({
        type: "tool.started",
        sessionId: this.sessionId,
        runId: this.runId,
        name: event.call.name,
        call: event.call,
      });
    } else if (event.type === "tool-input-delta") {
      await this.publish({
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
      await this.publish({
        type: "model.message.phase",
        phase: event.phase,
        sessionId: this.sessionId,
        runId: this.runId,
      });
    } else if (event.type === "text-delta") {
      this.contentValue += event.text;
      this.metrics.addText(event.text);
      await this.publish({
        type: "model.text.delta",
        sessionId: this.sessionId,
        runId: this.runId,
        delta: event.text,
      });
    } else if (event.type === "thinking-delta") {
      this.thinkingValue += event.text;
      this.metrics.addThinking(event.text);
      await this.publish({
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
}
