import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function nativeHomeKey(home: string) {
  let path = resolve(home);
  try {
    path = realpathSync.native(path);
  } catch (error) {
    // A first launch can create the home after reserving it.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return process.platform === "win32" ? path.toLowerCase() : path;
}

// Each resource has its own empty file. SQLite takes an OS-backed writer
// reservation without writing any rows. Closing or losing the process drops
// only its own reservation. Never unlink the file while a peer may have it open.
export function acquireCliOwner(root: string, key: readonly unknown[], busy: () => Error) {
  const directory = join(root, "cli-owners");
  const id = createHash("sha256").update(JSON.stringify(key)).digest("hex");
  let handle: DatabaseSync | undefined;
  try {
    mkdirSync(directory, { recursive: true });
    handle = new DatabaseSync(join(directory, id + ".sqlite"));
    handle.exec("BEGIN IMMEDIATE");
  } catch (cause) {
    handle?.close();
    if ((cause as { errcode?: number })?.errcode === 5) throw busy();
    throw new Error("Check the CLI storage directory and retry.", { cause });
  }
  return () => {
    handle?.close();
    handle = undefined;
  };
}
