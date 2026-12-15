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

function content(data: unknown) {
  const body = object(data);
  if (!Array.isArray(body?.content)) return text(body?.text);
  return text(body.content.flatMap(part =>
    part?.type === "text" && part.synthetic !== true && text(part.text) ? [part.text] : [],
  ).join("\n"));
}

function columns(db: DatabaseSync, table: string) {
  return new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(row => row.name));
}

function legacyQuery(db: DatabaseSync) {
  const parts = columns(db, "part");
  const messages = columns(db, "message");
  // Some writers only timestamp the message. Keep parts in a stable order
  // and never join a part from another session, even on a duplicate message ID.
  return db.prepare(`SELECT m.id, m.time_created,
      ${messages.has("time_updated") ? "m.time_updated" : "m.time_created"} AS updated,
      CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.role') END AS role,
      CASE WHEN json_valid(p.data) THEN CASE
        WHEN json_extract(p.data, '$.type') = 'text' AND json_extract(p.data, '$.synthetic') IS NOT 1
        THEN json_extract(p.data, '$.text') END END AS body
    FROM message m JOIN part p ON p.message_id = m.id
      ${parts.has("session_id") ? "AND p.session_id = m.session_id" : ""}
    WHERE m.session_id = ? ORDER BY m.time_created, m.id, ${parts.has("time_created") ? "p.time_created," : ""} p.id`);
}

function timestamp(value: unknown) {
  return typeof value === "number" && value > 0 && Number.isFinite(new Date(value).valueOf()) ? value : 0;
}

export function readOpenCodeHistory(db: DatabaseSync, path: string, signal: AbortSignal) {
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
    const messages = modern ? db.prepare(`SELECT id, time_created, time_updated AS updated, type AS role, data AS body
      FROM session_message WHERE session_id = ? AND type IN ('user','assistant') ORDER BY seq, id`) : legacyQuery(db);
    for (const row of db.prepare("SELECT * FROM " + table).iterate()) {
      signal.throwIfAborted();
      const id = text(row.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (modern && row.time_archived != null) continue;
      const transcript: AgentSessionHistoryMessage[] = [];
      let first = 0, last = 0, previousId: unknown;
      for (const item of messages.iterate(id)) {
        signal.throwIfAborted();
        const role = item.role;
        if (role !== "user" && role !== "assistant") continue;
        const body = modern ? content(item.body) : text(item.body);
        if (!body) continue;
        first ||= timestamp(item.time_created);
        last = Math.max(last, timestamp(item.updated), timestamp(item.time_created));
        const previous = transcript.at(-1);
        if (!modern && previous && item.id === previousId)
          transcript[transcript.length - 1] = { role, text: previous.text + "\n" + body };
        else transcript.push({ role, text: body });
        previousId = item.id;
      }
      const created = timestamp(row.time_created) || first;
      const updated = timestamp(row.time_updated) || last || created;
      if (!updated) continue;
      records.push({
        ...sessionRecord("opencode", path, path, id, new Date(updated), {
          messages: transcript, cwd: text(row.directory ?? row.cwd ?? row.working_dir),
          model: model(row.model), title: text(row.title), parentId: text(row.parent_id ?? row.parent_session_id),
          createdAt: created ? new Date(created).toISOString() : undefined,
        }),
        database: true,
      });
    }
  }
  if (!recognized) throw new Error("Unrecognized OpenCode history database");
  return records;
}
