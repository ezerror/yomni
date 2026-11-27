import type {
  AgentEvent,
  ChatMessage,
  RunEvent,
  RunId,
  SessionId,
  ToolCall,
} from "./domain";
type ExternalToolEvent = Extract<
  AgentEvent,
  { type: "external-tool" | "external-tool-output" }
>;
function patchChanges(input: unknown): unknown {
  return (input as { changes?: unknown } | undefined)?.changes;
}
/** External tool results are evidence, never jobs in Yomni's tool execution/recovery queue. */
export class CliToolProjection {
  private pending = new Map<string, ToolCall>();
  private output = new Map<string, string>();
  private finished = new Set<string>();
  constructor(
    private readonly sessionId: SessionId,
    private readonly runId: RunId,
    private readonly persist: (
      messages: readonly ChatMessage[],
    ) => Promise<void>,
    private readonly publish: (event: RunEvent) => Promise<void>,
  ) {}
  async accept(event: ExternalToolEvent) {
    if (this.finished.has(event.id)) return;
    let call = this.pending.get(event.id);
    if (event.type === "external-tool-output") {
      if (!call || !event.delta) return;
      this.output.set(
        event.id,
        (this.output.get(event.id) ?? "") + event.delta,
      );
      await this.publish({
        type: "tool.output.delta",
        sessionId: this.sessionId,
        runId: this.runId,
        toolCallId: call.id,
        delta: event.delta,
      });
      return;
    }
    const changes = event.name === "fileChange" ? patchChanges(event.input) : undefined;
    if (!call) {
      call = {
        id: `${this.runId}:${event.id}`,
        name: `cli.${event.name}`,
        title: event.name,
        input: event.input ?? {},
        ...(event.order === undefined ? {} : { activityOrder: event.order }),
        ...(event.executionOrigin ? { executionOrigin: event.executionOrigin } : {}),
      };
      this.pending.set(event.id, call);
      await this.publish({
        type: "tool.started",
        sessionId: this.sessionId,
        runId: this.runId,
        name: call.name,
        call,
      });
    } else if (
      event.input !== undefined &&
      (Object.keys(call.input ?? {}).length === 0 ||
        (call.name === "cli.fileChange" &&
          Array.isArray(changes) &&
          changes.length > 0 &&
          JSON.stringify(patchChanges(call.input)) !== JSON.stringify(changes)))
    ) {
      call = { ...call, input: event.input };
      this.pending.set(event.id, call);
      await this.publish({
        type: "tool.started",
        sessionId: this.sessionId,
        runId: this.runId,
        name: call.name,
        call,
      });
    }
    if (event.status === "running") return;
    await this.save(event.id, call, {
      content: event.output || this.output.get(event.id) || "",
      outcome: event.status,
      ...(event.commandOutcome ? { commandOutcome: event.commandOutcome } : {}),
      ...(event.status === "completed" && event.images
        ? { images: event.images }
        : {}),
    });
  }

  private async save(
    id: string,
    call: ToolCall,
    details: Pick<ChatMessage, "content" | "outcome" | "commandOutcome" | "images">,
  ) {
    const createdAt = new Date().toISOString();
    const assistant: ChatMessage = {
      id: `${call.id}:call`,
      sourceRunId: this.runId,
      role: "assistant",
      content: "",
      toolCalls: [call],
      ...(call.activityOrder === undefined
        ? {}
        : { activityOrder: call.activityOrder }),
      createdAt,
    };
    const result: ChatMessage = {
      ...details,
      id: `${call.id}:result`,
      sourceRunId: this.runId,
      role: "tool",
      toolCallId: call.id,
      createdAt,
    };
    await this.persist([assistant, result]);
    this.pending.delete(id);
    this.output.delete(id);
    this.finished.add(id);
    await this.publish({
      type: "tool.finished",
      sessionId: this.sessionId,
      runId: this.runId,
      message: result,
    });
    await this.publish({
      type: "run.step.saved",
      preserveDraft: true,
      sessionId: this.sessionId,
      runId: this.runId,
      messages: [assistant, result],
    });
  }
  async finish(status: "cancelled" | "failed") {
    for (const [id, call] of this.pending)
      await this.save(id, call, {
        outcome: status,
        content: this.output.get(id) || (status === "failed"
          ? "The CLI ended before reporting the outcome. This tool may already have run. Inspect the existing result before retrying."
          : ""),
      });
  }
}
