import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function nativeHomeKey(home: string) {
  let path = resolve(home);
  const suffix: string[] = [];
  // A new account may be created below a junction after we take the
  // reservation. Canonicalize its existing ancestor before appending the tail.
  for (;;) {
    try {
      const key = join(realpathSync.native(path), ...suffix.reverse());
      return process.platform === "win32" ? key.toLowerCase() : key;
    } catch (error) {
      const parent = dirname(path);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
      suffix.push(basename(path));
      path = parent;
    }
  }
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
  private readonly writers = new Map<string, { closing?: Promise<void> }>();
  private readonly storage: string | undefined;
  private readonly agent: string;
  private readonly busy: () => Error;
  private readonly threadKey: (id: string) => string;

  constructor(
    storage: string | undefined, agent: string, busy: () => Error,
    threadKey: (id: string) => string = id => id,
  ) {
    this.storage = storage;
    this.agent = agent;
    this.busy = busy;
    this.threadKey = threadKey;
  }

  open(home: string) {
    const root = nativeHomeKey(home);
    const owner: { closing?: Promise<void> } = {};
    const keys = new Map<string, (() => void) | undefined>();
    let closed = false;
    const close = () => {
      closed = true;
      for (const [key, release] of keys) {
        if (this.writers.get(key) === owner) this.writers.delete(key);
        release?.();
      }
      keys.clear();
    };
    return {
      close,
      closeAfter: (exit: Promise<void>) => {
        owner.closing ??= exit.then(close);
      },
      pendingClose: (id: string) => this.writers.get(JSON.stringify([root, this.threadKey(id)]))?.closing,
      claim: (id: string) => {
        if (closed || owner.closing || !id) throw new Error("The CLI thread is unavailable.");
        const threadId = this.threadKey(id);
        const key = JSON.stringify([root, threadId]);
        const existing = this.writers.get(key);
        if (existing === owner) return;
        if (existing) throw this.busy();
        const release = this.storage
          ? acquireCliOwner(this.storage, ["native", this.agent, root, threadId], this.busy) : undefined;
        this.writers.set(key, owner);
        keys.set(key, release);
      },
    };
  }
}

export type NativeThreadLease = ReturnType<NativeThreadOwners["open"]>;
