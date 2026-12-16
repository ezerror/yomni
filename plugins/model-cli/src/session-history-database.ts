import { DatabaseSync } from "node:sqlite";
import { readOpenCodeHistory } from "./opencode-history";
import type { AgentSessionHistoryMessage } from "@yomni/contracts/model-cli";
import { sessionRecord, type HistoryRecord } from "./session-history";

function time(value: unknown) {
  if (typeof value === "number") return new Date(value < 10_000_000_000 ? value * 1000 : value);
  return new Date(typeof value === "string" ? value : "");
}

function string(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function messageText(value: unknown): string | undefined {
  const text = string(value);
  if (!text) return;
  if (!text.startsWith("[") && !text.startsWith("{")) return text;
  try {
    const parsed = JSON.parse(text);
    const parts = Array.isArray(parsed) ? parsed : [parsed];
    return string(parts.map((part) => string(part?.text) ?? "").filter(Boolean).join("\n")) ?? text;
  } catch {
    return text;
  }
}

export function readHistoryDatabase(agent: "opencode" | "hermes" | "zcode", path: string, signal: AbortSignal, sessionId?: string): HistoryRecord[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON");
    if (agent === "opencode") {
      // Metadata, part counts and all pages must describe the same WAL snapshot.
      db.exec("BEGIN");
      try { return readOpenCodeHistory(db, path, signal, sessionId); }
      finally { db.exec("ROLLBACK"); }
    }
    const hermes = agent === "hermes";
    const sessions = db.prepare(hermes ? "SELECT * FROM sessions" : "SELECT * FROM session");
    const messages = db.prepare(hermes
      ? "SELECT role, content AS text FROM messages WHERE session_id = ? AND role IN ('user','assistant') ORDER BY timestamp, id"
      : "SELECT json_extract(m.data, '$.role') AS role, m.id, json_extract(p.data, '$.text') AS text " +
        "FROM message m JOIN part p ON p.message_id = m.id WHERE m.session_id = ? " +
        "AND json_extract(p.data, '$.type') = 'text' ORDER BY m.time_created, m.id, p.time_created, p.id");
    const records: HistoryRecord[] = [];
    for (const row of sessions.iterate()) {
      signal.throwIfAborted();
      const id = string(row.id), created = time(row.time_created ?? row.started_at);
      const updated = time(row.time_updated ?? row.last_activity_at ?? row.ended_at ?? row.started_at);
      if (!id || !Number.isFinite(updated.valueOf())) continue;
      const transcript: AgentSessionHistoryMessage[] = [];
      let lastId: unknown;
      for (const item of messages.iterate(id)) {
        signal.throwIfAborted();
        const text = messageText(item.text);
        if ((item.role !== "user" && item.role !== "assistant") || !text) continue;
        const previous = transcript.at(-1);
        if (previous && item.id && item.id === lastId) transcript[transcript.length - 1] = {
          role: previous.role, text: previous.text + "\n" + text,
        };
        else transcript.push({ role: item.role, text });
        lastId = item.id;
      }
      records.push({
        ...sessionRecord(agent, path, path, id, updated, {
          messages: transcript,
          cwd: string(row.directory ?? row.cwd ?? row.working_dir),
          model: string(row.model),
          title: string(row.title),
          createdAt: Number.isFinite(created.valueOf()) ? created.toISOString() : undefined,
          parentId: string(row.parent_id ?? row.parent_session_id),
        }),
        database: true,
      });
    }
    return records;
  } finally {
    db.close();
  }
}
