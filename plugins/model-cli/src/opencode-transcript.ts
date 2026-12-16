import type { DatabaseSync } from "node:sqlite";

const pageBytes = 2 * 1024 * 1024;

function columns(db: DatabaseSync, table: string) {
  return new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(row => row.name));
}

interface Message {
  id: string;
  rowid: number;
  created: number;
  updated: number;
  role: "user" | "assistant";
  text: string;
  oversized: number;
}

type Omission = {
  id: string;
  rowid: number;
  role: "system";
  presentation: "history-item-too-large";
  count: number;
};

export type OpenCodePage = {
  rows: (Message | Omission)[];
  beforeMessageRowId: number;
  hasMore: boolean;
};

// Keep an omission attached to the raw message. It must not fill a separate
// page slot or become assistant/user text in a resumed conversation.
function page(groups: Message[], beforeMessageRowId: number, hasMore: boolean): OpenCodePage {
  const rows: OpenCodePage["rows"] = [];
  for (const group of groups.reverse()) {
    if (group.text) rows.push(group);
    if (group.oversized) rows.push({
      role: "system", id: group.text ? group.id + ":omission" : group.id,
      rowid: group.rowid, presentation: "history-item-too-large", count: group.oversized,
    });
  }
  return { rows, beforeMessageRowId, hasMore };
}

function legacyStatements(db: DatabaseSync) {
  const parts = columns(db, "part"), messages = columns(db, "message");
  const physical = db.prepare("SELECT wr FROM pragma_table_list WHERE name='message'").get()?.wr !== 1;
  const scoped = parts.has("session_id");
  const updated = parts.has("time_updated") ? "p.time_updated" : parts.has("time_created") ? "p.time_created" : "0";
  const counts = db.prepare(`SELECT COUNT(*) AS n, ${physical ? "COALESCE(MAX(rowid),0)" : "COUNT(*)"} AS last FROM message WHERE session_id=?`);
  const activity = db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(${updated}),0) AS last FROM part p
    ${scoped ? "WHERE p.session_id=?" : "JOIN message m ON m.id=p.message_id WHERE m.session_id=?"}`);
  // Keep text in SQLite until requested. Never copy the base64 payload of
  // an attachment into a JS string. Some old writers timestamp only messages.
  const query = db.prepare(`SELECT m.id, ${physical ? "m.rowid" : "dense_rank() OVER (ORDER BY m.id)"} AS cursor, m.time_created,
      ${messages.has("time_updated") ? "m.time_updated" : "m.time_created"} AS updated,
      CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.role') END AS role,
      CASE WHEN json_valid(p.data) THEN CASE
        WHEN json_extract(p.data, '$.type') = 'text' AND json_extract(p.data, '$.synthetic') IS NOT 1
        THEN json_extract(p.data, '$.text') END END AS body,
      length(CAST(p.data AS BLOB)) > ${pageBytes} AS large
    FROM message m LEFT JOIN part p ON p.message_id = m.id
      ${scoped ? "AND p.session_id = m.session_id" : ""}
    WHERE m.session_id = ? ORDER BY m.time_created DESC, m.id DESC, ${parts.has("time_created") ? "p.time_created," : ""} p.id`);

  return { query, counts, activity };
}

function modernStatements(db: DatabaseSync) {
  const counts = db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(seq),0) AS last,
    COALESCE(MAX(time_updated),0) AS updated FROM session_message WHERE session_id=?`);
  // Parse only objects, and do not transport attachment payloads through JS.
  // Empty arrays are authoritative even if the same row has an old text field.
  const query = db.prepare(`SELECT m.id, m.seq AS cursor, m.time_created, m.time_updated AS updated, m.type AS role,
    CASE WHEN p.type='object' THEN CASE WHEN json_extract(p.value,'$.type')='text'
      AND json_type(p.value,'$.synthetic') IS NOT 'true' AND json_type(p.value,'$.text')='text'
      THEN json_extract(p.value,'$.text') END
    WHEN p.key IS NULL AND json_valid(m.data) THEN CASE WHEN json_type(m.data,'$.content') IS NOT 'array'
      AND json_type(m.data,'$.text')='text' THEN json_extract(m.data,'$.text') END END AS body,
    length(CAST(p.value AS BLOB)) > ${pageBytes} AS large
    FROM session_message m LEFT JOIN json_each(CASE WHEN json_valid(m.data) THEN
      CASE WHEN json_type(m.data,'$.content')='array' THEN m.data END END,'$.content') p
    WHERE m.session_id=? AND m.type IN ('user','assistant') ORDER BY m.seq DESC, m.id DESC, p.key`);
  return { query, counts, activity: undefined };
}

export function openCodeTranscriptReader(db: DatabaseSync, modern = false) {
  const { counts, activity, query } = modern ? modernStatements(db) : legacyStatements(db);
  const table = modern ? "session_v2" : "session";
  const directory = columns(db, table).has("directory") ?
    db.prepare("SELECT directory FROM " + table + " WHERE id=?") : undefined;

  function signal(sessionId: string, cwd?: string | null) {
    const m = counts.get(sessionId)!, p = activity?.get(sessionId);
    const path = cwd === undefined ? directory?.get(sessionId)?.directory : cwd;
    return {
      cwd: typeof path === "string" ? path : null, messageCount: Number(m.n), partCount: Number(p?.n ?? 0),
      maxMessageRowId: Number(m.last), maxPartTimeUpdated: Number(p?.last ?? m.updated),
    };
  }

  // One pass in provider order. A hidden row advances the raw cursor but
  // consumes no visible slot. An over-budget row starts the following page.
  function* groups(sessionId: string, abort?: AbortSignal) {
    let current: Message | undefined;
    const bodies: string[] = [];
    for (const item of query.iterate(sessionId)) {
      abort?.throwIfAborted();
      if (current && (current.id !== item.id || current.rowid !== item.cursor)) {
        current.text = bodies.join("\n");
        yield current;
        current = undefined;
        bodies.length = 0;
      }
      if (item.role !== "user" && item.role !== "assistant") continue;
      current ??= {
        id: String(item.id), rowid: Number(item.cursor), role: item.role, text: "", oversized: 0,
        created: Number(item.time_created), updated: Number(item.updated),
      };
      if (typeof item.body === "string" && item.body.trim()) bodies.push(item.body);
      else if (item.large) current.oversized++;
    }
    if (current) {
      current.text = bodies.join("\n");
      yield current;
    }
  }

  function* pages(sessionId: string, limit: number, abort?: AbortSignal, before?: number): Generator<OpenCodePage, void> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid history page size");
    let rows: Message[] = [], bytes = 0, cursor = 0;
    let seeking = before !== undefined;
    for (const row of groups(sessionId, abort)) {
      if (seeking) {
        if (row.rowid === before) seeking = false;
        continue;
      }
      if (row.text || row.oversized) {
        const size = Buffer.byteLength(row.text);
        if (rows.length && (rows.length >= limit || bytes + size > pageBytes)) {
          yield page(rows, cursor, true);
          abort?.throwIfAborted();
          rows = [];
          bytes = 0;
        }
        rows.push(row);
        bytes += size;
      }
      cursor = row.rowid;
    }
    if (seeking) throw new Error("OpenCode history changed. Refresh history.");
    if (rows.length) yield page(rows, cursor, false);
  }
  return { signal, pages };
}
