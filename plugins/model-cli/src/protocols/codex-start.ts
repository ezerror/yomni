import type { RpcMessage } from "../transport/stdio-rpc";
import { codexThreadId, codexTurnId } from "./codex-frame-identity";

export function replayedCodexFrame(message: RpcMessage) {
  const p = message.params;
  return (
    message.method !== "connection/closed" &&
    (p?._meta?.isReplay === true ||
      p?.turn?._meta?.isReplay === true ||
      p?.item?._meta?.isReplay === true)
  );
}

function uncertain() {
  return new Error(
    "Codex could not confirm the turn start. Check the last turn before sending again.",
  );
}

// Frames can overtake the start reply. Delivery evidence can rule out a
// retry without being sufficient to associate a turn with an edited input.
export class CodexStart {
  private activity = false;
  private observed?: string;
  private ambiguous = false;
  private ended = false;

  observe(message: RpcMessage, threadId: string) {
    const { method, params: p = {} } = message;
    if (method === "connection/closed") {
      this.activity = this.ended = true;
      return;
    }
    if (!method?.startsWith("item/") && !method?.startsWith("turn/")) return;
    const target = codexThreadId(p);
    if (target && target !== threadId) return;
    this.activity = true;
    if (method === "turn/completed") this.ended = true;
    if (method !== "turn/started") return;
    const id = p.turn?.id;
    if (
      target !== threadId ||
      message.id !== undefined ||
      typeof id !== "string" ||
      !id.trim() ||
      codexTurnId(p) !== id ||
      (this.observed && this.observed !== id)
    ) {
      this.ambiguous = true;
    } else this.observed = id;
  }

  beforeRetry() {
    if (this.activity) throw uncertain();
  }

  receipt(
    result: { threadId?: string; turn?: { id?: string } } | undefined,
    threadId: string,
  ) {
    const id = result?.turn?.id;
    const target = codexThreadId(result ?? {});
    if (
      !threadId ||
      typeof id !== "string" ||
      !id.trim() ||
      this.ambiguous ||
      codexTurnId(result ?? {}) !== id ||
      (target !== undefined && target !== threadId) ||
      (this.observed && this.observed !== id)
    )
      throw uncertain();
    return id;
  }

  // Only a newly allocated thread can be stopped from a notification alone.
  // Never promote this hint to a persisted receipt or a rewind point.
  stopHint() {
    return this.ambiguous || this.ended ? undefined : this.observed;
  }
}
