import { openCodeTranscriptReader } from "./opencode-transcript";
import type { DatabaseSync } from "node:sqlite";
import type { AgentSessionHistoryMessage } from "@yomni/contracts/model-cli";
import { sessionRecord, type HistoryRecord } from "./session-history";

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string") return;
  try {
    const row = JSON.parse(value);
    if (row && typeof row === "object" && !Array.isArray(row)) return row;
  } catch { /* A partially written row must not hide unrelated conversations. */ }
}

function model(value: unknown) {
  if (!text(value)?.trimStart().startsWith("{")) return text(value);
  const ref = object(value);
  return text(ref?.id) ?? text(ref?.modelID);
}

function columns(db: DatabaseSync, table: string) {
  return new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(row => row.name));
}

function timestamp(value: unknown) {
  return typeof value === "number" && value > 0 && Number.isFinite(new Date(value).valueOf()) ? value : 0;
}

export function readOpenCodeHistory(db: DatabaseSync, path: string, signal: AbortSignal, sessionId?: string) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(r => r.name));
  const records: HistoryRecord[] = [];
  const seen = new Set<string>();
  let recognized = false;
  // Upgrades can leave both schemas in the same database. A migrated ID
  // belongs to v2, including an archived session whose old copy is still present.
  for (const modern of [true, false]) {
    const table = modern ? "session_v2" : "session";
    if (!tables.has(table)) continue;
    if (modern) {
      const fields = columns(db, "session_message");
      if (!["id", "session_id", "seq", "type", "data", "time_created", "time_updated"]
        .every(name => fields.has(name))) continue;
    } else if (!tables.has("message") || !tables.has("part")) continue;
    recognized = true;
    const reader = openCodeTranscriptReader(db, modern);
    const rows = sessionId === undefined
      ? db.prepare("SELECT * FROM " + table).iterate()
      : db.prepare("SELECT * FROM " + table + " WHERE id=?").iterate(sessionId);
    for (const row of rows) {
      signal.throwIfAborted();
      const id = text(row.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (modern && row.time_archived != null) continue;
      const transcript: AgentSessionHistoryMessage[] = [];
      let first = 0, last = 0, oversized = 0;
      const cwd = text(row.directory ?? row.cwd ?? row.working_dir);
      const activity = reader.signal(id, cwd ?? null);
      last = timestamp(activity.maxPartTimeUpdated);
      if (activity.messageCount && (modern || activity.partCount)) {
        for (const page of reader.pages(id, 128, signal)) {
          for (let i = page.rows.length - 1; i >= 0; i--) {
            const message = page.rows[i]!;
            if (message.role === "system") {
              oversized += message.count;
              continue;
            }
            first = timestamp(message.created) || first;
            last = Math.max(last, timestamp(message.updated), timestamp(message.created));
            transcript.push({ role: message.role, text: message.text });
          }
        }
        transcript.reverse();
      }
      const created = timestamp(row.time_created) || first;
      const updated = Math.max(timestamp(row.time_updated), last, created);
      if (!updated) continue;
      records.push({
        ...sessionRecord("opencode", path, path, id, new Date(updated), {
          messages: transcript, cwd,
          model: model(row.model), title: text(row.title), parentId: text(row.parent_id ?? row.parent_session_id),
          createdAt: created ? new Date(created).toISOString() : undefined,
        }),
        database: true,
        ...(oversized && { oversizedParts: oversized }),
      });
    }
  }
  if (!recognized) throw new Error("Unrecognized OpenCode history database");
  return records;
}
