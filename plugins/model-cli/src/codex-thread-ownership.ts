import { resolve } from "node:path";
import { terminalHandoffError } from "@yomni/contracts";

/** Different Yomni chats and profiles can point at the same native thread.
 * Match the launch home, not the profile or project that selected it. */
export class CodexThreadOwners {
  private readonly writers = new Map<string, symbol>();

  open(home: string) {
    const resolved = resolve(home);
    const root = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    const owner = Symbol();
    const keys = new Set<string>();
    let closed = false;
    return {
      claim: (threadId: string) => {
        if (closed || !threadId) throw new Error("The Codex thread is unavailable.");
        const key = JSON.stringify([root, threadId]);
        const existing = this.writers.get(key);
        if (existing && existing !== owner)
          throw terminalHandoffError("TERMINAL_BUSY", "Finish the active Codex turn or return from Terminal first.");
        this.writers.set(key, owner);
        keys.add(key);
      },
      close: () => {
        closed = true;
        for (const key of keys) if (this.writers.get(key) === owner) this.writers.delete(key);
        keys.clear();
      },
    };
  }
}

export type CodexThreadLease = ReturnType<CodexThreadOwners["open"]>;
