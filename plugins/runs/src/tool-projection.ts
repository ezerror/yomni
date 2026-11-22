import type {
  AgentEvent,
  ChatMessage,
  RunEvent,
  RunId,
  SessionId,
  ToolCall,
} from "./domain";
type ExternalToolEvent = Extract<AgentEvent, { type: "external-tool" }>;
/** External tool results are evidence, never jobs in Yomni's tool execution/recovery queue. */
export class CliToolProjection {
  private pending = new Map<string, ToolCall>();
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
    if (!call) {
      call = {
        id: `${this.runId}:${event.id}`,
        name: `cli.${event.name}`,
        title: event.name,
        input: event.input ?? {},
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
      Object.keys(call.input ?? {}).length === 0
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
    const createdAt = new Date().toISOString();
    const assistant: ChatMessage = {
      id: `${call.id}:call`,
      sourceRunId: this.runId,
      role: "assistant",
      content: "",
      toolCalls: [call],
      createdAt,
    };
    const result: ChatMessage = {
      id: `${call.id}:result`,
      sourceRunId: this.runId,
      role: "tool",
      content: event.output ?? "",
      toolCallId: call.id,
      createdAt,
      outcome: event.status,
      ...(event.status === "completed" && event.images
        ? { images: event.images }
        : {}),
    };
    await this.persist([assistant, result]);
    this.pending.delete(event.id);
    this.finished.add(event.id);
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
  async finish() {
    for (const [id, call] of this.pending)
      await this.accept({
        type: "external-tool",
        id,
        name: call.title ?? call.name,
        status: "failed",
        output: "The CLI ended before reporting the outcome. This tool may already have run. Inspect the existing result before retrying.",
      });
  }
}
