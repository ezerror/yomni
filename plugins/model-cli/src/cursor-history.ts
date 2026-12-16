import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, posix, win32 } from "node:path";
import { sessionRecord, type HistoryRecord } from "./session-history";

export interface CursorOwner {
  configDir: string;
  id: string;
  chat: NonNullable<HistoryRecord["ownedChat"]>;
  messages: HistoryRecord["messages"];
}

// ACP and terminal sessions have separate stores. Discover only paths that
// a local conversation actually owns and never open Cursor's opaque store.
export async function readCursorHistory(owners: readonly CursorOwner[], signal: AbortSignal) {
  const rows: HistoryRecord[] = [];
  const unique = new Map<string, CursorOwner | null>();
  for (const owner of owners) {
    if (!isAbsolute(owner.configDir) || !/^[a-z0-9_-]{1,255}$/i.test(owner.id)) continue;
    const dir = join(owner.configDir,"acp-sessions",owner.id);
    const key = process.platform === "win32" ? dir.toLowerCase() : dir;
    const prior = unique.get(key);
    if (prior === undefined) unique.set(key,owner);
    else if (prior?.chat.sessionId !== owner.chat.sessionId || prior.chat.projectId !== owner.chat.projectId)
      unique.set(key,null);
  }
  for (const owner of unique.values()) {
    signal.throwIfAborted();
    if (!owner) continue;
    const dir = join(owner.configDir,"acp-sessions",owner.id);
    const store = join(dir,"store.db");
    const meta = join(dir,"meta.json");
    try {
      const [folder,db,info] = await Promise.all([lstat(dir),lstat(store),lstat(meta)]);
      if (!folder.isDirectory() || !db.isFile() || !info.isFile() || info.size > 1024 * 1024) continue;
      const data = JSON.parse(await readFile(meta,{encoding:"utf8",signal}));
      const cwd = typeof data?.cwd === "string" ? data.cwd.trim() : "";
      if (!posix.isAbsolute(cwd) && !win32.isAbsolute(cwd)) continue;
      const title = typeof data.title === "string" ? data.title.trim().replace(/\s+/g," ") : undefined;
      const row = sessionRecord("cursor",dir,store,owner.id,db.mtime,{
        cwd,title,messages:owner.messages,createdAt:db.birthtime.toISOString(),
      });
      rows.push({...row,ownedChat:owner.chat});
    } catch (error) {
      signal.throwIfAborted();
      // Cursor can publish the store before creating or completing its metadata.
      if (error instanceof SyntaxError || ["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw error;
    }
  }
  return rows;
}
