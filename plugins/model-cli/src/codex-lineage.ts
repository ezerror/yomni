import { lstat, readdir, type FileHandle } from "node:fs/promises";
import type { Readable } from "node:stream";
import { basename, dirname, join } from "node:path";
import { transcriptStream } from "./codex-rollout";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const validId = new RegExp("^" + uuid + "$", "i");
const rollout = new RegExp(
  "^rollout-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-(" +
    uuid + ")(?:_(" + uuid + "))?[.]jsonl(?:[.]zst)?$", "i");

export function physicalThread(path: string, metadataId?: string) {
  const parts = rollout.exec(basename(path));
  if (metadataId !== undefined) {
    // A paginated segment can have a metadata UUID followed by its physical UUID.
    if (!parts) return metadataId;
    const id = metadataId.toLowerCase();
    if (![parts[1]?.toLowerCase(), parts[2]?.toLowerCase()].includes(id)) throw incomplete();
    return (parts[2] ?? parts[1]!).toLowerCase();
  }
  return (parts?.[2] ?? parts?.[1])?.toLowerCase();
}

export interface HistoryPosition {
  thread_id: string;
  end_byte_offset: number;
  end_ordinal_exclusive: number;
}

export interface RolloutSource {
  id: string;
  path: string;
  end?: HistoryPosition;
  base?: HistoryPosition;
  paginated?: boolean;
  lastTurnId?: string;
  interrupted?: Set<string>;
}

const incomplete = () => new Error("The Codex conversation history is incomplete. Refresh history before continuing.");

// Share one lookup per store during a scan. Never chase an ID into a second account.
export class CodexHistorySources {
  private readonly indexes = new Map<string, Promise<Map<string, string>>>();

  async parent(path: string, position: HistoryPosition, signal: AbortSignal): Promise<RolloutSource> {
    let dir = dirname(path);
    while (!["sessions", "archived_sessions"].includes(basename(dir))) {
      if (dir === dirname(dir)) throw incomplete();
      dir = dirname(dir);
    }
    const id = position.thread_id.toLowerCase();
    for (const kind of ["sessions", "archived_sessions"]) {
      signal.throwIfAborted();
      const store = join(dirname(dir), kind);
      let pending = this.indexes.get(store);
      if (!pending) {
        pending = this.index(store, signal);
        this.indexes.set(store, pending);
      }
      const found = (await pending).get(id);
      if (found) return { id, path: found, end: position };
    }
    throw incomplete();
  }

  private async index(store: string, signal: AbortSignal) {
    const paths = new Map<string, string>();
    const info = await lstat(store).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const pending = info?.isDirectory() ? [store] : [];
    while (pending.length) {
      signal.throwIfAborted();
      const dir = pending.pop()!;
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) pending.push(path);
        if (!entry.isFile()) continue;
        const id = physicalThread(path);
        if (!id) continue;
        const previous = paths.get(id);
        if (!previous || previous === path + ".zst") paths.set(id, path);
      }
    }
    return paths;
  }
}

function historyBase(value: HistoryPosition): HistoryPosition {
  if (typeof value.thread_id !== "string" || !validId.test(value.thread_id) ||
      !Number.isSafeInteger(value.end_byte_offset) || value.end_byte_offset < 1 ||
      !Number.isSafeInteger(value.end_ordinal_exclusive) || value.end_ordinal_exclusive < 1) throw incomplete();
  return value;
}

// Positions count *decoded* bytes, including CRLF. Never seek in compressed
// data, round to a nearby line, or consume a later turn from a growing parent.
export async function* codexLines(stream: Readable, signal: AbortSignal, end?: number) {
  let remaining = end ?? Infinity;
  let pieces: Buffer[] = [];
  let length = 0;
  let compacted: string | undefined;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    signal.throwIfAborted();
    const part = chunk.subarray(0, remaining);
    remaining -= part.length;
    let offset = 0;
    while (offset < part.length) {
      const newline = part.indexOf(10, offset);
      const bytes = part.subarray(offset, newline < 0 ? part.length : newline);
      if (!compacted) pieces.push(bytes);
      length += bytes.length;
      // Compaction snapshots can exceed 16 MiB. Count their full length but
      // retain only the canonical Codex header and ordinal for validation.
      if (!compacted && pieces.length && length >= 1024 && length - bytes.length < 1024) {
        const head = Buffer.concat(pieces, 1024).toString("utf8");
        const match = /^\{"timestamp":"[^"\\]*",(?:"ordinal":\d+,)?"type":"compacted","payload":\{/.exec(head);
        if (match) {
          compacted = match[0] + "}}";
          pieces = [];
        }
      }
      if (newline < 0) break;
      yield compacted ?? (pieces.length === 1 ? bytes : Buffer.concat(pieces, length)).toString("utf8");
      pieces = [];
      compacted = undefined;
      length = 0;
      offset = newline + 1;
    }
    if (!remaining) break;
  }
  if (end !== undefined && (remaining || length)) throw incomplete();
  if (length) yield compacted ?? Buffer.concat(pieces, length).toString("utf8");
}

export async function* codexRows(file: FileHandle, source: RolloutSource, size: number, signal: AbortSignal) {
  let ordinal: number | undefined;
  let lineNumber = 0;
  const stream = transcriptStream(file, source.path, size, signal);
  for await (const line of codexLines(stream, signal, source.end?.end_byte_offset)) {
    lineNumber++;
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch {
      if (source.end || source.base) throw incomplete();
      continue;
    }
    if (ordinal === undefined) {
      if (row?.type !== "session_meta" || typeof row.payload?.id !== "string") {
        if (source.end) throw incomplete();
        continue;
      }
      const meta = row.payload;
      source.paginated = meta.history_mode === "paginated";
      const physical = source.paginated ? physicalThread(source.path, meta.id) : undefined;
      const id = source.end ? physical : meta.id;
      if (id !== source.id) {
        if (source.end) throw incomplete();
        return;
      }
      if (meta.history_base != null) source.base = historyBase(meta.history_base);
      if ((source.end || source.base) && !source.paginated) throw incomplete();
      ordinal = source.base?.end_ordinal_exclusive ?? 0;
    }
    if (source.end && (row?.ordinal !== ordinal || ordinal >= source.end.end_ordinal_exclusive)) throw incomplete();
    ordinal++;
    yield { row, at: lineNumber };
  }
  if (source.end && ordinal !== source.end.end_ordinal_exclusive) throw incomplete();
}
