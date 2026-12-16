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

/** Different Yomni chats and profiles can point at the same native thread.
 * Match the launch home, not the profile or project that selected it. */
export class NativeThreadOwners {
  private readonly writers = new Map<string, symbol>();
  private readonly storage: string | undefined;
  private readonly agent: string;
  private readonly busy: () => Error;

  constructor(storage: string | undefined, agent: string, busy: () => Error) {
    this.storage = storage;
    this.agent = agent;
    this.busy = busy;
  }

  open(home: string) {
    const root = nativeHomeKey(home);
    const owner = Symbol();
    const keys = new Map<string, (() => void) | undefined>();
    let closed = false;
    return {
      claim: (threadId: string) => {
        if (closed || !threadId) throw new Error("The CLI thread is unavailable.");
        const key = JSON.stringify([root, threadId]);
        const existing = this.writers.get(key);
        if (existing === owner) return;
        if (existing) throw this.busy();
        const release = this.storage
          ? acquireCliOwner(this.storage, ["native", this.agent, root, threadId], this.busy) : undefined;
        this.writers.set(key, owner);
        keys.set(key, release);
      },
      close: () => {
        closed = true;
        for (const [key, release] of keys) {
          if (this.writers.get(key) === owner) this.writers.delete(key);
          release?.();
        }
        keys.clear();
      },
    };
  }
}

export type NativeThreadLease = ReturnType<NativeThreadOwners["open"]>;
