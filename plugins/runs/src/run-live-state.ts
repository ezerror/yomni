import type { RunEvent, RunSnapshot } from "./domain";

/** Synchronous projection: snapshots and emitted deltas share a monotonic cursor. */
export class RunLiveState {
  private sequence = 0;
  private readonly states = new Map<string, RunSnapshot>();
  read(sessionId: string, runId: string): RunSnapshot | undefined {
    const state = this.states.get(sessionId);
    return state?.runId === runId ? structuredClone(state) : undefined;
  }
  begin(snapshot: RunSnapshot): void {
    this.states.set(snapshot.sessionId, {
      ...snapshot,
      eventSequence: this.sequence,
    });
  }
  merge(stored: readonly RunSnapshot[]): readonly RunSnapshot[] {
    return stored.map(
      (snapshot) => this.states.get(snapshot.sessionId) ?? snapshot,
    );
  }
  apply(event: RunEvent): RunEvent {
    const sequenced = { ...event, eventSequence: ++this.sequence };
    const current = this.states.get(event.sessionId);
    if (!current || current.runId !== event.runId) return sequenced;
    let next: RunSnapshot = { ...current, eventSequence: this.sequence };
    switch (event.type) {
      case "run.input.wait":
        next = {
          ...next,
          awaitingInput: event.waiting
            ? [...new Set([...(next.awaitingInput ?? []), event.toolCallId])]
            : (next.awaitingInput ?? []).filter(
                (id) => id !== event.toolCallId,
              ),
        };
        break;
      case "run.delegation.wait":
        next = { ...next, awaitingChildren: event.waiting };
        break;
      case "model.message.phase":
        next = { ...next, messagePhase: event.phase };
        break;
      case "run.compaction":
        next = { ...next, compaction: event.state };
        break;
      case "run.started":
        next = { ...next, status: "running" };
        break;
      case "model.text.delta":
        next = { ...next, content: (next.content ?? "") + event.delta };
        break;
      case "model.thinking.delta":
        next = { ...next, thinking: (next.thinking ?? "") + event.delta };
        break;
      case "model.activity":
        next = {
          ...next,
          activityMessages: [
            ...(next.activityMessages ?? []).filter((item) => item.id !== event.message.id),
            event.message,
          ],
        };
        break;
      case "tool.output.delta":
        next = {
          ...next,
          toolCalls: (next.toolCalls ?? []).map((call) =>
            call.id === event.toolCallId
              ? { ...call, outputPreview: (call.outputPreview ?? "") + event.delta }
              : call,
          ),
        };
        break;
      case "run.metrics":
        next = { ...next, metrics: event.metrics };
        break;
      case "tool.input.delta": {
        const calls = next.toolCalls ?? [];
        if (event.reset) {
          next = {
            ...next,
            toolCalls: calls.filter((call) => call.id !== event.toolCallId),
          };
          break;
        }
        const previous = calls.find((call) => call.id === event.toolCallId);
        const preview =
          event.preview ??
          (
            previous?.input as
              | {
                  __streamingPreview?: import("@yomni/contracts").ToolInputPreview;
                }
              | undefined
          )?.__streamingPreview;
        next = {
          ...next,
          toolCalls: [
            ...calls.filter((call) => call.id !== event.toolCallId),
            {
              id: event.toolCallId,
              name: event.name,
              title: event.name,
              input: { __streamingPreview: preview ?? {} },
            },
          ],
        };
        break;
      }
      case "tool.started":
        next = {
          ...next,
          phase: "tool",
          toolCalls: [
            ...(next.toolCalls ?? []).filter(
              (call) => call.id !== event.call.id,
            ),
            event.call,
          ],
        };
        break;
      case "tool.finished":
        next = {
          ...next,
          toolResults: [
            ...(next.toolResults ?? []).filter(
              (item) => item.toolCallId !== event.message.toolCallId,
            ),
            event.message,
          ],
        };
        break;
      case "run.step.saved":
        if (event.preserveDraft) {
          const savedMessages = new Set(event.messages.map((message) => message.id));
          const saved = new Set(
            event.messages.flatMap((message) => message.toolCalls?.map((call) => call.id) ?? []),
          );
          next = {
            ...next,
            phase: saved.size && !next.toolCalls?.some((call) => !saved.has(call.id)) ? "model" : next.phase,
            activityMessages: (next.activityMessages ?? []).filter((item) => !savedMessages.has(item.id)),
            toolCalls: next.toolCalls?.filter((call) => !saved.has(call.id)) ?? [],
            toolResults: next.toolResults?.filter((result) => !saved.has(result.toolCallId ?? "")) ?? [],
          };
          break;
        }
        next = {
          ...next,
          awaitingInput: [],
          messagePhase: undefined,
          phase: "model",
          content: "",
          thinking: "",
          activityMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        break;
      case "run.completed":
        next = {
          ...next,
          status: "completed",
          awaitingInput: [],
          awaitingChildren: false,
          content: "",
          thinking: "",
          activityMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        break;
      case "run.cancelled":
        next = {
          ...next,
          status: "cancelled",
          awaitingInput: [],
          awaitingChildren: false,
          content: "",
          thinking: "",
          activityMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        break;
      case "run.failed":
        next = {
          ...next,
          status: event.interrupted ? "interrupted" : "failed",
          awaitingInput: [],
          awaitingChildren: false,
          error: event.message,
          content: "",
          thinking: "",
          activityMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        break;
    }
    this.states.set(event.sessionId, next);
    const terminal = [...this.states.values()].filter((item) =>
      ["completed", "failed", "cancelled", "interrupted"].includes(item.status),
    );
    for (const item of terminal.slice(0, Math.max(0, terminal.length - 64)))
      this.states.delete(item.sessionId);
    return sequenced;
  }
}
