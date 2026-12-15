import type { AgentEvent } from "@yomni/contracts";
import type { RpcRecord } from "./native-process";

type Kind = "text" | "thinking";
type Part = { text: string; emitted: number; closed: boolean };

// Pi can interleave several blocks. The host has one append-only stream per
// kind, so only its earliest open block may stream directly to the draft.
class Lane {
  private readonly parts = new Map<number, Part>();
  private readonly finished = new Set<number>();
  private started = false;
  constructor(private readonly kind: Kind) {}

  *receive(
    index: number,
    text: string | undefined,
    close: boolean,
  ): Generator<AgentEvent> {
    if (this.finished.has(index)) return;
    let part = this.parts.get(index);
    if (part?.closed) return;
    if (!part) {
      part = { text: "", emitted: 0, closed: false };
      this.parts.set(index, part);
    }
    if (close) {
      if (text && (!part.emitted || text.startsWith(part.text)))
        part.text = text;
      part.closed = true;
    } else if (text) part.text += text;
    // Pi opens blocks in order, but their deltas and closes may interleave.
    for (const [id, current] of this.parts) {
      yield* this.emit(current);
      if (!current.closed) break;
      this.parts.delete(id);
      this.finished.add(id);
    }
  }

  private *emit(part: Part): Generator<AgentEvent> {
    if (part.text.length <= part.emitted) return;
    const separator = this.started && !part.emitted ? "\n" : "";
    const text = separator + part.text.slice(part.emitted);
    this.started = true;
    part.emitted = part.text.length;
    yield { type: `${this.kind}-delta`, text };
  }

  *finish(): Generator<AgentEvent> {
    for (const index of [...this.parts.keys()].sort((a, b) => a - b))
      yield* this.emit(this.parts.get(index)!);
  }
}

export class PiAssistantBlocks {
  private readonly text = new Lane("text");
  private readonly thinking = new Lane("thinking");

  *update(frame: RpcRecord | undefined): Generator<AgentEvent> {
    if (!frame) return;
    const index = frame.contentIndex ?? 0;
    if (!Number.isSafeInteger(index) || index < 0) return;
    const kind =
      frame.type === "text_delta" ||
      frame.type === "text_end" ||
      frame.type === "text_start"
        ? "text"
        : frame.type === "thinking_delta" ||
            frame.type === "thinking_end" ||
            frame.type === "thinking_start"
          ? "thinking"
          : undefined;
    if (!kind) return;
    const close = frame.type.endsWith("_end");
    const text = close ? frame.content : frame.delta;
    yield* this[kind].receive(
      index,
      typeof text === "string" ? text : undefined,
      close,
    );
  }

  *finish(content: unknown): Generator<AgentEvent> {
    const blocks =
      typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (Array.isArray(blocks)) {
      for (const [index, block] of blocks.entries()) {
        const kind: unknown = block?.type;
        if (kind !== "text" && kind !== "thinking") continue;
        if (typeof block[kind] === "string")
          yield* this[kind].receive(index, block[kind], true);
      }
    }
    yield* this.thinking.finish();
    yield* this.text.finish();
  }
}
