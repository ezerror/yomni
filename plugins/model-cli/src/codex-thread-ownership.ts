import { terminalHandoffError } from "@yomni/contracts";
import { acquireCliOwner, nativeHomeKey } from "./cli-ownership";

export const codexBusy = () =>
  terminalHandoffError("TERMINAL_BUSY", "Finish the active Codex turn or return from Terminal first.");

/** Different Yomni chats and profiles can point at the same native thread.
 * Match the launch home, not the profile or project that selected it. */
export class CodexThreadOwners {
  private readonly writers = new Map<string, symbol>();

  constructor(private readonly storage?: string) {}

  open(home: string) {
    const root = nativeHomeKey(home);
    const owner = Symbol();
    const keys = new Map<string, (() => void) | undefined>();
    let closed = false;
    return {
      claim: (threadId: string) => {
        if (closed || !threadId) throw new Error("The Codex thread is unavailable.");
        const key = JSON.stringify([root, threadId]);
        const existing = this.writers.get(key);
        if (existing === owner) return;
        if (existing) throw codexBusy();
        const release = this.storage
          ? acquireCliOwner(this.storage, ["native", "codex", root, threadId], codexBusy) : undefined;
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

export type CodexThreadLease = ReturnType<CodexThreadOwners["open"]>;
