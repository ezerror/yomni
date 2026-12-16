import type { AgentConnection, ConnectionInspection } from "@yomni/contracts";
import { isDeepStrictEqual } from "node:util";

type Models = ConnectionInspection["models"];
export class ListingChanged extends Error {
  constructor() {
    super("CLI account changed. Refresh the model list.");
  }
}
type Scope = Pick<
  AgentConnection,
  "id" | "authentication" | "executable" | "launchArgs"
>;
type Entry = {
  identity: string;
  models: Models;
  retryAt: number;
  pending?: Promise<ConnectionInspection>;
};

// Some providers return a reduced fallback menu during discovery. Only
// combine observations from the current process and the very same launch.
export class ModelListings {
  private readonly entries = new Map<string, Entry>();
  private generation = 0;
  onLiveChange?: () => void;
  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly home?: () => string,
    private readonly executableStamp?: (command: string) => string | undefined,
  ) {}

  private identity(scope: Scope) {
    return JSON.stringify([
      scope.executable,
      this.executableStamp?.(scope.executable),
      scope.launchArgs,
      scope.authentication,
      this.home?.(),
    ]);
  }

  private current(scope: Scope) {
    const entry = this.entries.get(scope.id);
    return entry && entry.identity === this.identity(scope) ? entry : undefined;
  }

  private obtain(scope: Scope): Entry {
    const current = this.current(scope);
    if (current) return current;
    if (this.entries.has(scope.id)) this.forget(scope.id);
    const entry = { identity: this.identity(scope), models: [], retryAt: 0 };
    this.entries.set(scope.id, entry);
    return entry;
  }

  get revision() {
    return this.generation;
  }
  forget(id: string) {
    if (this.entries.delete(id)) this.generation++;
  }
  clear() {
    this.entries.clear();
    this.generation++;
  }
  listing(scope: Scope) {
    return !!this.current(scope)?.pending;
  }
  hasDueListing() {
    const now = this.now();
    return [...this.entries.values()].some(
      (entry) => !entry.pending && entry.retryAt !== 0 && entry.retryAt <= now,
    );
  }
  due(scope: Scope) {
    const entry = this.current(scope);
    return !entry || (!entry.pending && this.now() >= entry.retryAt);
  }
  request(scope: Scope) {
    const entry = this.current(scope);
    if (entry && !entry.pending) entry.retryAt = 0;
  }
  // A person may have fixed the command while discovery was still probing.
  // Share a success. On failure allow one new probe, never on a retired entry.
  async manualRefresh(scope: Scope) {
    const entry = this.current(scope);
    this.request(scope);
    if (!entry?.pending) return;
    const result = await entry.pending.catch(() => undefined);
    if (this.current(scope) !== entry) throw new ListingChanged();
    if (!result && !entry.pending) entry.retryAt = 0;
    return result;
  }
  models(scope: Scope) {
    return this.current(scope)?.models;
  }

  private record(entry: Entry, models: Models, live: boolean) {
    if (!models.length) return;
    const ids = new Set(models.map((m) => m.id));
    const keep = live || ids.size < entry.models.length;
    const missing = keep ? entry.models.filter((m) => !ids.has(m.id)) : [];
    const next = [...models, ...missing];
    const changed = !isDeepStrictEqual(entry.models, next);
    entry.models = next;
    if (!live) entry.retryAt = this.now() + 5 * 60_000;
    if (live && changed) this.onLiveChange?.();
  }
  // Capture the account before starting the process. An invalidated chat
  // must never repopulate the menu of the next account.
  observe(scope: Scope, live = true) {
    const entry = this.obtain(scope);
    return (models: Models) => {
      if (this.current(scope) === entry) this.record(entry, models, live);
    };
  }

  refresh(scope: Scope, probe: () => Promise<ConnectionInspection>) {
    const entry = this.obtain(scope);
    if (entry.pending) return entry.pending;
    const record = this.observe(scope, false);
    const flight = Promise.resolve()
      .then(async () => {
        if (this.current(scope) !== entry) throw new ListingChanged();
        const info = await probe();
        if (this.current(scope) !== entry) throw new ListingChanged();
        if (!info.connected || info.account.state !== "connected")
          this.forget(scope.id);
        else if (info.models.length) record(info.models);
        else throw new Error("No CLI models returned. Refresh the model list.");
        // Persist only the actual probe. Extra rows are projected at read time.
        return info;
      })
      .catch((error) => {
        if (this.current(scope) !== entry) throw new ListingChanged();
        entry.retryAt = this.now() + 30_000;
        throw error;
      })
      .finally(() => {
        delete entry.pending;
      });
    entry.pending = flight;
    return flight;
  }
}
