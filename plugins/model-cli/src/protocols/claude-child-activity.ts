import type { AgentEvent } from "@yomni/contracts";

type Activity = Extract<AgentEvent, { type: "activity-message" }>;
type Kind = Activity["kind"];
type Frame = Record<string, any>;

// Child streams can interleave at any token. Keep a separate cumulative
// activity for each producer and mode so neither disturbs the root draft.
export class ClaudeChildActivity {
  private serial = 0;
  private readonly streams = new Map<string, Map<Kind, Activity>>();

  private row(parent: string, kind: Kind, text: string, append: boolean) {
    let group = this.streams.get(parent);
    if (!group) this.streams.set(parent, (group = new Map()));
    const prior = group.get(kind);
    const order = prior?.order ?? ++this.serial;
    const row: Activity = {
      type: "activity-message",
      id: "claude-child-" + order,
      order,
      kind,
      done: false,
      text: append && prior ? prior.text + text : text,
    };
    group.set(kind, row);
    return row;
  }

  private *finish(parent: string): Generator<Activity> {
    const group = this.streams.get(parent);
    if (!group) return;
    this.streams.delete(parent);
    for (const item of group.values()) yield { ...item, done: true };
  }

  *observe(frame: Frame): Generator<Activity> {
    const parent = frame.parent_tool_use_id;
    if (typeof parent !== "string") return;
    if (frame.type === "stream_event") {
      const event = frame.event;
      if (event?.type === "message_start") yield* this.finish(parent);
      const delta = event?.delta;
      if (
        delta?.type === "text_delta" &&
        typeof delta.text === "string" &&
        delta.text
      )
        yield this.row(parent, "commentary", delta.text, true);
      if (
        delta?.type === "thinking_delta" &&
        typeof delta.thinking === "string" &&
        delta.thinking
      )
        yield this.row(parent, "reasoning", delta.thinking, true);
    } else if (frame.type === "assistant" || frame.type === "result") {
      if (frame.type === "assistant" && Array.isArray(frame.message?.content)) {
        const snapshot = { text: "", thinking: "" };
        for (const block of frame.message.content) {
          if (block?.type === "text" && typeof block.text === "string")
            snapshot.text += block.text;
          if (block?.type === "thinking" && typeof block.thinking === "string")
            snapshot.thinking += block.thinking;
        }
        if (snapshot.text) this.row(parent, "commentary", snapshot.text, false);
        if (snapshot.thinking)
          this.row(parent, "reasoning", snapshot.thinking, false);
      }
      yield* this.finish(parent);
    }
  }

  *finishAll() {
    for (const key of this.streams.keys()) yield* this.finish(key);
  }
}
