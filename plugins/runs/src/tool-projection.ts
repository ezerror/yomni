import { Buffer } from "node:buffer";
import { externalToolCallIdentity, toolOutputPreview } from "@yomni/contracts";
import type {
  AgentEvent,
  ChatMessage,
  RunEvent,
  RunId,
  SessionId,
  ToolCall,
  ToolImage,
  Attachment,
} from "./domain";
type ExternalToolEvent = Extract<
  AgentEvent,
  { type: "external-tool" | "external-tool-output" }
>;
const liveOutputLimit = 64 * 1024;
function patchChanges(input: unknown): unknown {
  return (input as { changes?: unknown } | undefined)?.changes;
}

function restoreCodexCommandOutput(output: string, streamed: string): string {
  let bytes: Buffer | undefined;
  for (const match of output.matchAll(/\n\.\.\. ([1-9]\d*) bytes omitted \.\.\.\n/g)) {
    // Codex retains equally sized UTF-8 byte ranges at the start and end.
    const omitted = Number(match[1]);
    if (!Number.isSafeInteger(omitted)) continue;
    bytes ??= Buffer.from(streamed);
    const retained = bytes.length - omitted;
    if (retained <= 0) continue;
    const headLength = Math.floor(retained / 2);
    const tailOffset = bytes.length - (retained - headLength);
    const head = bytes.toString("utf8", 0, headLength);
    const tail = bytes.toString("utf8", tailOffset);
    if (match.index === head.length && output === head + match[0] + tail)
      return streamed;
  }
  return output;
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
    private readonly storeImages?: (
      images: readonly ToolImage[],
    ) => Promise<readonly Attachment[] | undefined>,
  ) {}
  async accept(event: ExternalToolEvent) {
    if (this.finished.has(event.id)) return;
    let call = this.pending.get(event.id);
    if (event.type === "external-tool-output") {
      if (!call || !event.delta) return;
      const previous = this.output.get(event.id) ?? "";
      this.output.set(event.id, previous + event.delta);
      const remaining = liveOutputLimit - previous.length;
      if (remaining <= 0) return;
      const delta = event.delta.length <= remaining ? event.delta :
        event.delta.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
      if (!delta) return;
      await this.publish({
        type: "tool.output.delta",
        sessionId: this.sessionId,
        runId: this.runId,
        toolCallId: call.id,
        delta,
      });
      return;
    }
    // A web action can start without a target. Preserve the initial query when
    // the completion only adds a URL or a list of queries.
    const webUpdate = call?.name === "cli.webSearch" && event.executionOrigin === "codex-native"
      && event.input && typeof event.input === "object"
      ? { ...(typeof call.input === "object" ? call.input : {}), ...event.input }
      : undefined;
    const changes = event.name === "fileChange" ? patchChanges(event.input) : undefined;
    if (!call) {
      call = {
        ...externalToolCallIdentity(this.runId, event),
        title: event.name,
        input: event.input ?? {},
        ...(event.order === undefined ? {} : { activityOrder: event.order }),
        ...(event.executionOrigin ? { executionOrigin: event.executionOrigin } : {}),
        ...(event.cliActivity ? { cliActivity: event.cliActivity } : {}),
      };
      this.pending.set(event.id, call);
      await this.publish({
        type: "tool.started",
        sessionId: this.sessionId,
        runId: this.runId,
        name: call.name,
        call,
      });
    } else {
      const inputChanged = event.input !== undefined &&
      (Object.keys(call.input ?? {}).length === 0 ||
        (webUpdate && JSON.stringify(webUpdate) !== JSON.stringify(call.input)) ||
        (call.name === "cli.fileChange" &&
          Array.isArray(changes) &&
          changes.length > 0 &&
          JSON.stringify(patchChanges(call.input)) !== JSON.stringify(changes)));
      const cliActivity = call.cliActivity ?? event.cliActivity;
      if (inputChanged || cliActivity !== call.cliActivity) {
        call = {
          ...call,
          input: inputChanged ? webUpdate ?? event.input : call.input,
          ...(cliActivity ? { cliActivity } : {}),
        };
        this.pending.set(event.id, call);
        await this.publish({
          type: "tool.started",
          sessionId: this.sessionId,
          runId: this.runId,
          name: call.name,
          call,
        });
      }
    }
    if (event.status === "running") return;
    const streamed = this.output.get(event.id) ?? "";
    let content = event.output || streamed;
    if (
      event.output &&
      streamed &&
      call.name === "cli.commandExecution" &&
      call.executionOrigin === "codex-native"
    )
      content = restoreCodexCommandOutput(event.output, streamed);
    // Resolve media before the retryable checkpoint. A lost acknowledgement
    // must reuse the same attachment IDs as well as the same message IDs.
    const images = event.status === "completed" ? event.images : undefined;
    const attachments = images?.length ? await this.storeImages?.(images) : undefined;
    await this.save(event.id, call, {
      content,
      outcome: event.status,
      ...(event.commandOutcome ? { commandOutcome: event.commandOutcome } : {}),
      ...(attachments ? { attachments } : images?.length ? { images } : {}),
    });
  }

  private async save(
    id: string,
    call: ToolCall,
    details: Pick<ChatMessage, "content" | "outcome" | "commandOutcome" | "images" | "attachments">,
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
    const displayResult = { ...result, ...toolOutputPreview(result.content) };
    this.pending.delete(id);
    this.output.delete(id);
    this.finished.add(id);
    await this.publish({
      type: "tool.finished",
      sessionId: this.sessionId,
      runId: this.runId,
      message: displayResult,
    });
    await this.publish({
      type: "run.step.saved",
      preserveDraft: true,
      sessionId: this.sessionId,
      runId: this.runId,
      messages: [assistant, displayResult],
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
