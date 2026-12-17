import { createHash } from "node:crypto";
import type { ChatMessage } from "@yomni/contracts";

// Both the search index and the transcript importer stop at the last
// foreground turn. A replayed header must not move that boundary backwards.
export class CodexTurnCursor {
  private readonly seen = new Set<string>();
  current = "";

  observe(type: unknown, payload: Record<string, unknown>) {
    const id = payload.turn_id;
    if (typeof id !== "string" || !id || this.seen.has(id)) return;
    if (type !== "turn_context") {
      if (type !== "event_msg") return;
      const item = payload.item as { type?: unknown } | undefined;
      if (payload.type !== "task_started" &&
          !["UserMessage", "userMessage", "user_message"].includes(String(item?.type))) return;
    }
    this.seen.add(id);
    this.current = id;
    return id;
  }
}

// Native item and call IDs can be local to one turn. Keep existing IDs for
// imports created by older releases, but give later occurrences stable keys.
export class CodexTurnIdentity {
  private readonly messages = new Set<string>();
  private readonly calls = new Set<string>();

  constructor(prior: readonly ChatMessage[] = []) {
    for (const row of prior) {
      this.messages.add(row.id);
      for (const call of row.toolCalls ?? []) this.calls.add(call.id);
      if (row.toolCallId) this.calls.add(row.toolCallId);
    }
  }

  append(turnId: string, rows: readonly ChatMessage[]): ChatMessage[] {
    const anchors = new Map<string, string>();
    const calls = new Map<string, string>();
    const claim = (used: Set<string>, source: string) => {
      let id = source;
      for (let attempt = 0; used.has(id); attempt++) {
        const key = createHash("sha256")
          .update(JSON.stringify([turnId, source, attempt]))
          .digest("hex");
        id = (used === this.calls ? "codex:" : "codex-") + key;
      }
      used.add(id);
      return id;
    };
    return rows.map((row) => {
      const id = claim(this.messages, row.id);
      if (!row.runInterruption) anchors.set(row.id, id);
      const toolCalls = row.toolCalls?.map((call) => {
        const id = claim(this.calls, call.id);
        calls.set(call.id, id);
        return id === call.id ? call : { ...call, id };
      });
      const result = row.toolCallId && calls.get(row.toolCallId);
      const start =
        row.runInterruption?.startMessageId &&
        anchors.get(row.runInterruption.startMessageId);
      if (
        id === row.id &&
        (!start || start === row.runInterruption?.startMessageId) &&
        (!result || result === row.toolCallId) &&
        !toolCalls?.some((call, index) => call !== row.toolCalls?.[index])
      )
        return row;
      return {
        ...row,
        id,
        ...(toolCalls && { toolCalls }),
        ...(result && { toolCallId: result }),
        ...(start &&
          row.runInterruption && {
            runInterruption: { ...row.runInterruption, startMessageId: start },
          }),
      };
    });
  }
}

export function uniqueCodexTurns(raw: ReadonlyMap<string, ChatMessage[]>) {
  const ids = new CodexTurnIdentity();
  const turns = new Map<string, ChatMessage[]>();
  for (const [turn, rows] of raw) turns.set(turn, ids.append(turn, rows));
  return turns;
}
