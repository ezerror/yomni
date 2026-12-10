import type { AgentEvent } from "@yomni/contracts";

interface TurnItem {
  order: number;
  phase?: "commentary" | "final_answer";
  text: string;
  summary: string[];
  content: string[];
  done: boolean;
}

/** Codex deltas refer to items, with a separate index for each summary section. */
export class CodexTurnActivity {
  private readonly items = new Map<string, TurnItem>();

  hasItem(id: string): boolean {
    return this.items.has(id);
  }

  order(id: string): number {
    return this.item(id).order;
  }

  private item(id: string): TurnItem {
    let item = this.items.get(id);
    if (!item) {
      item = {
        order: this.items.size,
        text: "",
        summary: [],
        content: [],
        done: false,
      };
      this.items.set(id, item);
    }
    return item;
  }

  *accept(method: string, params: Record<string, any>): Iterable<AgentEvent> {
    const native = params.item;
    const delta = typeof params.delta === "string" ? params.delta : "";
    const started = method === "item/started";
    const done = method === "item/completed";
    const messageDelta = method === "item/agentMessage/delta";
    const summaryDelta = method === "item/reasoning/summaryTextDelta";
    const reasoningDelta = method === "item/reasoning/textDelta";
    const lifecycle = started || done;
    const isMessage =
      messageDelta || (lifecycle && native?.type === "agentMessage");
    const isReasoning =
      summaryDelta ||
      reasoningDelta ||
      (lifecycle && native?.type === "reasoning");
    if (!isMessage && !isReasoning) return;
    const id = lifecycle ? native?.id : params.itemId;
    if (typeof id !== "string") {
      if (delta)
        yield {
          type: isMessage ? "text-delta" : "thinking-delta",
          text: delta,
        };
      return;
    }
    const item = this.item(id);
    if (item.done) return;
    item.done = done;
    if (isMessage) {
      const before = item.text;
      const previousPhase = item.phase;
      if (lifecycle)
        item.phase =
          native.phase === "commentary" ? "commentary" : "final_answer";
      if (typeof native?.text === "string" && (done || native.text))
        item.text = native.text;
      else item.text += delta;
      if (item.phase === "commentary") {
        if (item.text || done)
          yield {
            type: "activity-message",
            id,
            order: item.order,
            kind: "commentary",
            text: item.text,
            done,
          };
      } else if (item.phase === "final_answer") {
        if (previousPhase !== item.phase)
          yield { type: "message-phase", phase: "final_answer" };
        const append =
          previousPhase === item.phase
            ? item.text.slice(before.length)
            : item.text;
        if (append) yield { type: "text-delta", text: append };
      }
      return;
    }
    if (lifecycle) {
      if (native.summary?.length) item.summary = native.summary;
      if (native.content?.length) item.content = native.content;
    } else {
      const parts = summaryDelta ? item.summary : item.content;
      const index =
        (summaryDelta ? params.summaryIndex : params.contentIndex) ?? 0;
      parts[index] = (parts[index] ?? "") + delta;
    }
    const text = (item.summary.some(Boolean) ? item.summary : item.content)
      .filter(Boolean)
      .join("\n\n");
    if (text || started || done)
      yield {
        type: "activity-message",
        id,
        order: item.order,
        kind: "reasoning",
        text,
        done,
      };
  }
}
