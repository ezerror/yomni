import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import * as orca from "orca:history";
import { readHistoryDatabase } from "../src/session-history-database.ts";

const pending = new Map();
function read(path, id) {
  const rows = readHistoryDatabase("opencode", path, new AbortController().signal);
  const row = rows.find(item => item.id === id);
  assert.ok(row);
  return row;
}

export function readOpenCodeTranscriptPage(args) {
  const page = orca.readOpenCodeTranscriptPage(args);
  const visible = page.items.flatMap(({message}) => {
    if (message.role !== "user" && message.role !== "assistant") return [];
    const text = message.blocks.filter(b => b.type === "text").map(b => b.text).join("\n");
    return text ? [{ role:message.role, text }] : [];
  });
  const key = JSON.stringify([args.dbPath,args.sessionId]);
  const rows = visible.concat(pending.get(key) ?? []);
  if (page.hasMore) pending.set(key, rows);
  else {
    pending.delete(key);
    assert.deepEqual(read(args.dbPath, args.sessionId).messages, rows);
    appendFileSync(__YOMNI_HISTORY_PROOF__, "text-" + rows.length + "\n");
  }
  return page;
}

export function readOpenCodeTranscriptSignal(path, id) {
  const signal = orca.readOpenCodeTranscriptSignal(path, id);
  assert.equal(read(path, id).entry.cwd, signal.cwd);
  appendFileSync(__YOMNI_HISTORY_PROOF__, "cwd\n");
  return signal;
}
