import type { ToolContext } from "@anypal/plugin-sdk/agent";

interface ToolInputPreview {
  path?: string;
  text?: string;
  added?: number;
  removed?: number;
}

type EditKind = "create" | "edit";
type StreamState = { raw: string; updatedAt: number };

function stringField(raw: string, name: string): string | undefined {
  const match = new RegExp(`"${name}"\\s*:\\s*"`).exec(raw);
  if (!match) return undefined;
  const start = match.index + match[0].length;
  let escaped = false;
  let end = raw.length;
  for (let index = start; index < raw.length; index++) {
    const char = raw[index];
    if (escaped) escaped = false;
    else if (char === "\\") escaped = true;
    else if (char === '"') {
      end = index;
      break;
    }
  }
  let encoded = raw.slice(start, end);
  // A model frame may stop in the middle of an escape sequence.
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return JSON.parse(`"${encoded}"`) as string;
    } catch {
      if (!encoded.length) return undefined;
      encoded = encoded.slice(0, -1);
    }
  }
  return undefined;
}

function lines(value: string): number {
  if (!value) return 0;
  let count = 1;
  for (let index = 0; index < value.length; index++)
    if (value.charCodeAt(index) === 10) count++;
  return count;
}

function estimatedChange(before: string, after: string) {
  const left = before.split("\n");
  const right = after.split("\n");
  let head = 0;
  while (
    head < left.length &&
    head < right.length &&
    left[head] === right[head]
  )
    head++;
  let tail = 0;
  while (
    tail < left.length - head &&
    tail < right.length - head &&
    left[left.length - 1 - tail] === right[right.length - 1 - tail]
  )
    tail++;
  return {
    added: Math.max(0, right.length - head - tail),
    removed: Math.max(0, left.length - head - tail),
  };
}

/** Bounded, presentation-only parser for model-generated file arguments. */
export class StreamingFilePreview {
  private readonly calls = new Map<string, StreamState>();

  accept(
    kind: EditKind,
    delta: string,
    context: ToolContext,
  ): ToolInputPreview | undefined {
    if (!context.toolCallId || context.signal.aborted) return undefined;
    const key = `${context.runId}:${context.toolCallId}`;
    const now = Date.now();
    for (const [id, state] of this.calls)
      if (now - state.updatedAt > 600_000) this.calls.delete(id);
    const state = this.calls.get(key) ?? { raw: "", updatedAt: now };
    state.raw += delta;
    state.updatedAt = now;
    if (state.raw.length > 128_000) {
      this.calls.delete(key);
      return undefined;
    }
    this.calls.set(key, state);
    const path = stringField(state.raw, "path");
    if (!path) return undefined;
    const before =
      kind === "edit" ? stringField(state.raw, "searchContent") : undefined;
    const after = stringField(
      state.raw,
      kind === "create" ? "content" : "replaceContent",
    );
    return {
      path,
      ...(after !== undefined ? { text: after.slice(-6_000) } : {}),
      ...(after !== undefined
        ? kind === "create"
          ? { added: lines(after), removed: 0 }
          : before !== undefined
            ? estimatedChange(before, after)
            : {}
        : {}),
    };
  }

  clear(context: ToolContext): void {
    if (context.toolCallId)
      this.calls.delete(`${context.runId}:${context.toolCallId}`);
  }
}
