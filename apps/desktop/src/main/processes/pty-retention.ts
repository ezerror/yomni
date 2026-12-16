import { AsyncResource } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PtyRetentionCode } from "@yomni/contracts";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import type { UserAccountSessionSnapshot } from "@yomni/contracts/user-accounts";
import { reconnectPty } from "./pty-host";
import type { PtyTicket } from "./pty-protocol";
import type { ProcessHandle } from "./process-adapter";

interface Session {
  owner: string;
  projectId?: string | undefined;
  sessionId: string;
}
interface Scope extends Session {
  workspacePath: string;
  terminalKey: string;
}
export interface SavedPty {
  version: 1;
  key: string;
  profile: string;
  session: string;
  account: string;
  ticket: PtyTicket;
  cwd: string;
  executable: string;
}
const digest = (input: unknown) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex");
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

export function retentionError(
  code: PtyRetentionCode,
  message: string,
  cause?: unknown,
) {
  return Object.assign(new Error(message, { cause }), { code });
}

/** Only the desktop sees the reconnect capability. No argv, environment,
 * transcript, user profile or PID is stored or accepted as proof of ownership. */
export class PtyRetention {
  private readonly directory: string;
  private readonly profileKey: string;
  private readonly lifetime = new AbortController();
  private user: string | undefined;
  private localOnly = false;
  private ready: Promise<void> | undefined;
  private revision = -1;
  private readonly active = new Map<string, () => void>();
  private readonly removing = new Map<string, Promise<void>>();
  private cleanup: Promise<void> = Promise.resolve();
  // Only this host-owned listener uses the desktop's declared account binding.
  // Lazy installation can originate in a plugin with no account permissions.
  private readonly watchAccount = AsyncResource.bind(() => this.watch());

  constructor(
    root: string,
    private readonly profile: string,
    private readonly account: () =>
      | Pick<ServiceHandle, "call" | "subscribe">
      | undefined,
  ) {
    this.directory = resolve(root, "processes", "retained-pty");
    this.profileKey = digest([this.directory, this.profile]);
  }

  key(scope: Scope) {
    return digest([
      this.directory,
      this.profile,
      scope.owner,
      scope.projectId,
      scope.sessionId,
      scope.workspacePath,
      scope.terminalKey,
    ]);
  }
  private sessionKey(scope: Session) {
    return digest([
      this.profileKey,
      scope.owner,
      scope.projectId,
      scope.sessionId,
    ]);
  }
  private filename(key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid terminal key");
    return join(this.directory, key + ".json");
  }
  private async keys() {
    try {
      const entries = await readdir(this.directory);
      return entries
        .filter((entry) => /^[0-9a-f]{64}\.json$/.test(entry))
        .map((entry) => entry.slice(0, -5));
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }
  private async read(key: string): Promise<SavedPty | undefined> {
    let text: string;
    try {
      text = await readFile(this.filename(key), "utf8");
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    let value: SavedPty;
    try {
      value = JSON.parse(text);
    } catch {
      throw retentionError("PTY_STORAGE", "Invalid retained terminal record");
    }
    if (
      value?.version !== 1 ||
      value.key !== key ||
      !/^[a-f0-9]{64}$/.test(value.profile) ||
      !/^[a-f0-9]{64}$/.test(value.session) ||
      !/^[a-f0-9]{64}$/.test(value.account) ||
      typeof value.executable !== "string" ||
      typeof value.cwd !== "string" ||
      !/^[a-f0-9]{32}$/.test(value.ticket?.id) ||
      !/^[a-f0-9]{64}$/.test(value.ticket?.secret)
    )
      throw retentionError("PTY_STORAGE", "Invalid retained terminal record");
    return value.profile === this.profileKey ? value : undefined;
  }
  forget(saved: SavedPty) {
    const id = saved.ticket.id;
    let pending = this.removing.get(id);
    if (!pending) {
      pending = this.removeRecord(saved).finally(() =>
        this.removing.delete(id),
      );
      this.removing.set(id, pending);
    }
    return pending;
  }
  private async removeRecord(saved: SavedPty) {
    this.active.delete(saved.ticket.id);
    const latest = await this.read(saved.key);
    if (latest?.ticket.id === saved.ticket.id)
      await unlink(this.filename(saved.key)).catch((error) => {
        if (!missing(error)) throw error;
      });
  }

  private change(snapshot?: UserAccountSessionSnapshot) {
    if (this.lifetime.signal.aborted) return;
    if (snapshot) {
      if (snapshot.revision < this.revision) return;
      this.revision = snapshot.revision;
    }
    const id = snapshot
      ? digest([this.profile, snapshot.session.user?.id ?? null])
      : digest([this.profile, "local-only", null]);
    if (id === this.user) return;
    const previous = this.user;
    this.user = id;
    const released = previous ? this.revokeActive() : undefined;
    this.cleanup = this.cleanup
      .then(() => this.retireOthers(id, released))
      .catch(() =>
        console.warn("[ProcessAdapter] Could not clean retained terminals"),
      );
  }
  private revokeActive() {
    const released = new Set([...this.active.keys(), ...this.removing.keys()]);
    for (const revoke of [...this.active.values()]) revoke();
    this.active.clear();
    return released;
  }
  private async retire(saved: SavedPty) {
    const pending = this.removing.get(saved.ticket.id);
    if (pending) return pending;
    const revoke = this.active.get(saved.ticket.id);
    if (revoke) revoke();
    else {
      try {
        const process = await reconnectPty(saved.ticket, {
          output() {},
          exit() {},
        });
        process.stop();
      } catch (error) {
        if (
          !missing(error) &&
          (error as NodeJS.ErrnoException).code !== "ECONNREFUSED"
        )
          throw error;
      }
    }
    await this.forget(saved);
  }
  async releaseSession(scope: Session) {
    const session = this.sessionKey(scope);
    for (const key of await this.keys()) {
      const saved = await this.read(key).catch(() => undefined);
      if (saved?.session !== session) continue;
      if (saved.account !== (await this.identity())) continue;
      await this.retire(saved);
    }
  }
  /** After the app owners have stopped, a profile move must also retire
   * disconnected workers whose panels were never restored in this run. */
  async releaseProfile() {
    await this.cleanup;
    await Promise.allSettled(this.removing.values());
    for (const key of await this.keys()) {
      const saved = await this.read(key).catch(() => undefined);
      if (saved) await this.retire(saved);
    }
  }
  private async retireOthers(
    account: string | undefined,
    released?: ReadonlySet<string>,
  ) {
    for (const key of await this.keys()) {
      const saved = await this.read(key).catch(() => undefined);
      if (!saved || saved.account === account || released?.has(saved.ticket.id))
        continue;
      await this.retire(saved).catch(() =>
        console.warn("[ProcessAdapter] Terminal is still connected"),
      );
    }
  }
  private invalidate() {
    this.ready = undefined;
    this.user = undefined;
    this.localOnly = false;
    this.revision = -1;
    const released = this.revokeActive();
    this.cleanup = this.cleanup
      .then(() => this.retireOthers(undefined, released))
      .catch(() =>
        console.warn("[ProcessAdapter] Terminal account cleanup failed"),
      );
  }
  bindingChanged() {
    if (this.localOnly && !this.lifetime.signal.aborted && this.account())
      this.invalidate();
  }
  private async watch() {
    const account = this.account();
    if (!account) {
      this.localOnly = true;
      this.change();
      return;
    }
    const watching = new AbortController();
    const signal = AbortSignal.any([this.lifetime.signal, watching.signal]);
    const changes = account.subscribe("changed", { signal });
    void (async () => {
      try {
        for await (const event of changes) {
          if (signal.aborted) return;
          this.change(event as UserAccountSessionSnapshot);
        }
      } catch {
        // The provider may be revoked independently of the current desktop.
      } finally {
        if (!signal.aborted) {
          watching.abort();
          this.invalidate();
        }
      }
    })();
    try {
      const initial = await account.call("snapshot", {}, { signal });
      signal.throwIfAborted();
      if (!initial) throw new Error("Terminal account unavailable");
      this.change(initial as UserAccountSessionSnapshot);
    } catch (error) {
      watching.abort();
      throw retentionError(
        "PTY_ACCOUNT",
        "Terminal account unavailable",
        error,
      );
    }
  }
  private async identity() {
    this.lifetime.signal.throwIfAborted();
    this.ready ??= this.watchAccount().catch((error) => {
      this.ready = undefined;
      throw error;
    });
    await this.ready;
    await this.cleanup;
    this.lifetime.signal.throwIfAborted();
    if (!this.user)
      throw retentionError("PTY_ACCOUNT", "Terminal account unavailable");
    return this.user;
  }
  async initialize() {
    if ((await this.keys()).length) await this.identity();
  }
  async find(key: string) {
    const saved = await this.read(key);
    if (!saved) return;
    const removing = this.removing.get(saved.ticket.id);
    if (removing) {
      await removing;
      return;
    }
    if (saved.account !== (await this.identity()))
      throw retentionError("PTY_ACCOUNT", "Retained terminal account changed");
    return saved;
  }
  async save(
    key: string,
    cwd: string,
    executable: string,
    handle: ProcessHandle,
    scope: Session,
  ) {
    if (!handle.setRetention || !handle.detach)
      throw new Error("Terminal cannot be retained");
    const account = await this.identity();
    const ticket = {
      id: randomBytes(16).toString("hex"),
      secret: randomBytes(32).toString("hex"),
    };
    const saved: SavedPty = {
      version: 1,
      key,
      account,
      ticket,
      cwd,
      executable,
      profile: this.profileKey,
      session: this.sessionKey(scope),
    };
    const path = this.filename(key);
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const file = await open(path, "wx", 0o600);
      try {
        try {
          await file.writeFile(JSON.stringify(saved));
          await file.sync();
        } finally {
          await file.close();
        }
      } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
      }
    } catch (error) {
      throw retentionError(
        "PTY_STORAGE",
        "Could not store terminal connection",
        error,
      );
    }
    try {
      await handle.setRetention(ticket);
      if (account !== this.user || this.lifetime.signal.aborted)
        throw retentionError("PTY_ACCOUNT", "Terminal account changed");
      return saved;
    } catch (error) {
      await handle.setRetention(null).catch(() => {});
      await this.forget(saved);
      throw error;
    }
  }
  track(saved: SavedPty, revoke: () => void) {
    this.lifetime.signal.throwIfAborted();
    if (saved.account !== this.user)
      throw retentionError("PTY_ACCOUNT", "Terminal account changed");
    this.active.set(saved.ticket.id, revoke);
  }
  close() {
    this.lifetime.abort();
    this.active.clear();
  }
}
