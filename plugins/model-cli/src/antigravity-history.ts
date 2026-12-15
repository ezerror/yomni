import { open, lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HistoryRecord } from "./session-history";

type Row = Record<string, unknown>;

function object(data: unknown): Row {
  return data && typeof data === "object" && !Array.isArray(data) ? data as Row : {};
}
function parse(data: string | undefined): Row {
  try { return object(JSON.parse(data ?? "")); } catch { return {}; }
}

function time(value: unknown) {
  const at = typeof value === "number" ? value < 1e10 ? value * 1000 : value :
    typeof value === "string" ? Date.parse(value) : NaN;
  return new Date(at).valueOf();
}

export function antigravityStep(row: Row) {
  if (typeof row.content !== "string" || !row.content.trim()) return;
  if (row.source === "MODEL" && row.type === "PLANNER_RESPONSE")
    return { role:"assistant" as const, text:row.content };
  if ((row.source !== "USER" && row.source !== "USER_EXPLICIT") ||
      (row.type !== "USER_INPUT" && row.type !== "REQUEST")) return;
  const marker = "<USER_REQUEST>";
  const start = row.content.indexOf(marker);
  const text = (start < 0 ? row.content : row.content.slice(start + marker.length).split("</USER_REQUEST>",1)[0]!).trim();
  if (text) return { role:"user" as const, text, at:time(row.created_at) };
}

const limit = 4 * 1024 * 1024;
async function indexFile(path: string, signal: AbortSignal) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || !info.size || info.size > limit) return;
    const file = await open(path);
    try {
      const buffer = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) return;
        offset += bytesRead;
      }
      return buffer.toString("utf8");
    } finally { await file.close(); }
  } catch {
    signal.throwIfAborted();
    return;
  }
}

function assign(map: Map<string,string|null>, id: unknown, value: unknown) {
  if (typeof id !== "string" || !id || typeof value !== "string" || value.length > 4096 || !isAbsolute(value)) return;
  map.set(id, map.has(id) && map.get(id) !== value ? null : value);
}

// Load once per refresh, separately from the log cache. Workspace metadata
// often appears after the final transcript write.
export async function antigravityWorkspaces(root: string, signal: AbortSignal) {
  const [history, metadata, projects, previous] = await Promise.all([
    "history.jsonl","cache/conversation_metadata.json","cache/projects.json","cache/last_conversations.json",
  ].map(name => indexFile(join(root, name), signal)));
  const explicit = new Map<string,string|null>();
  const folders = new Map<string,string|null>();
  const uris = new Map<string,string>();
  const prompts = new Map<string,{at:number; path:string}[]>();
  for (const line of history?.split(/\r?\n/, 10000) ?? []) {
    const { workspace, conversationId, timestamp, display } = parse(line);
    const at = time(timestamp);
    if (typeof workspace !== "string" || !isAbsolute(workspace) || !Number.isFinite(at)) continue;
    assign(explicit, conversationId, workspace);
    if (typeof display === "string" && display.trim() && !display.trim().endsWith("...")) {
      const key = display.trim();
      const matches = prompts.get(key) ?? [];
      matches.push({ at, path:workspace });
      prompts.set(key,matches);
    }
  }
  for (const [path,id] of Object.entries(parse(previous))) assign(explicit,id,path);
  for (const [key,value] of Object.entries(parse(projects))) {
    if (isAbsolute(key)) assign(folders,value,key);
    else assign(folders,key,value);
  }
  for (const [id,entry] of Object.entries(object(parse(metadata).conversations))) {
    const { ProjectID, WorkspaceURIs } = object(object(entry).summary);
    if (typeof ProjectID === "string" && folders.has(ProjectID)) {
      const folder = folders.get(ProjectID);
      if (folder) assign(explicit,id,folder);
      else explicit.set(id,null);
    }
    if (Array.isArray(WorkspaceURIs) && WorkspaceURIs.length === 1 && typeof WorkspaceURIs[0] === "string") {
      try { uris.set(id,fileURLToPath(WorkspaceURIs[0])); } catch { /* Not a local file URI. */ }
    }
  }
  return (record: HistoryRecord): HistoryRecord => {
    if (explicit.get(record.id) === null) return record;
    let cwd = explicit.get(record.id);
    const opening = record.antigravityOpeningAt;
    if (!cwd && opening !== undefined) {
      const first = record.messages.find(message => message.role === "user");
      const matches = prompts.get(first?.text ?? "")?.filter(row => Math.abs(row.at - opening) <= 2000);
      if (matches?.length === 1) cwd = matches[0]!.path;
    }
    cwd ??= uris.get(record.id);
    return cwd ? { ...record, entry:{ ...record.entry, cwd } } : record;
  };
}
