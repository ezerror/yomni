import type { PluginContext } from "@yomni/contracts/plugin";
import type { RunEvent } from "@yomni/contracts/run-execution";
import {
  PetRunActivity,
  type PetActivity,
  type PetRunSnapshot,
} from "./activity.ts";

const relevant = new Set([
  "run.started",
  "run.input.wait",
  "run.completed",
  "run.failed",
  "run.cancelled",
]);
/** Optional Runs observation never activates the execution graph merely to display a pet. */
export class PetRunObserver {
  private readonly host: PluginContext;
  private readonly changed: (state: PetActivity) => void;
  private readonly activity = new PetRunActivity();
  private key = "";
  private published: PetActivity = "idle";
  private subscription: AbortController | undefined;
  private refreshing: Promise<void> = Promise.resolve();
  private readonly readings = new Set<Promise<void>>();
  private readonly catalog: AsyncIterableIterator<unknown> | undefined;
  private readonly watching: Promise<void>;
  private closed = false;
  constructor(host: PluginContext, changed: (state: PetActivity) => void) {
    this.host = host;
    this.changed = changed;
    this.catalog = host.catalog?.changes(host.signal);
    void this.refresh();
    this.watching = (async () => {
      try {
        if (this.catalog)
          for await (const _revision of this.catalog) void this.refresh();
      } catch (error) {
        if (!host.signal.aborted)
          console.warn("Pet run catalog unavailable", error);
      }
    })();
    host.lifetime.defer(() => this.close());
  }
  get state(): PetActivity {
    return this.activity.state;
  }
  private publish() {
    const state = this.state;
    if (state !== this.published) {
      this.published = state;
      this.changed(state);
    }
  }
  private refresh(renew = false): Promise<void> {
    const operation = this.refreshing.then(() => this.connect(renew));
    this.refreshing = operation.catch((error) => {
      if (!this.host.signal.aborted && !this.closed)
        console.warn("Pet run activity unavailable", error);
    });
    return this.refreshing;
  }
  private async connect(renew: boolean): Promise<void> {
    if (this.closed || this.host.signal.aborted) return;
    const candidates = this.host.grantedPermissions.has("yomni.runs.read")
      ? (this.host.catalog?.list() ?? []).flatMap((row) =>
          row.enabled && row.available
            ? Object.entries(row.manifest.provides ?? {})
                .filter(
                  ([, offer]) =>
                    offer.contract === "yomni.runs.query" &&
                    offer.apiVersion === 1 &&
                    (offer.transport ?? "clone") === "clone",
                )
                .map(([service]) => ({
                  provider: row.manifest.id,
                  service,
                  generation: row.generation,
                }))
            : [],
        )
      : [];
    const selected = candidates.length === 1 ? candidates[0] : undefined;
    const key = selected ? JSON.stringify(selected) : "";
    if (key === this.key && !renew) return;
    const preserve = renew && key === this.key;
    this.key = key;
    this.subscription?.abort();
    this.subscription = undefined;
    if (!preserve) {
      this.activity.reset();
      this.publish();
    }
    if (!selected) return;
    const controller = new AbortController();
    this.subscription = controller;
    const signal = AbortSignal.any([this.host.signal, controller.signal]);
    const handle =
      this.host.services?.runs ??
      (await this.host.selectService!(
        "runs",
        { provider: selected.provider, service: selected.service },
        { signal },
      ));
    const events = handle.subscribe("event", { signal });
    let initialized = false;
    const buffered: RunEvent[] = [];
    const reading = (async () => {
      let renew = false;
      try {
        for await (const value of events) {
          if (signal.aborted || this.subscription !== controller) break;
          const event = value as RunEvent;
          if (!relevant.has(event.type)) continue;
          if (!initialized) buffered.push(event);
          else {
            this.activity.accept(event);
            this.publish();
          }
        }
      } catch (error) {
        renew =
          !signal.aborted && (error as { code?: string }).code === "TIMEOUT";
        const current = this.host.catalog
          ?.list()
          .find((row) => row.manifest.id === selected.provider);
        if (
          !renew &&
          !signal.aborted &&
          this.host.grantedPermissions.has("yomni.runs.read") &&
          current?.available &&
          current.generation === selected.generation
        )
          console.warn("Pet run subscription ended", error);
      } finally {
        controller.abort();
        await events.return?.();
        if (this.key === key && this.subscription === controller) {
          if (renew && !this.closed && !this.host.signal.aborted)
            void this.refresh(true);
          else {
            this.activity.reset();
            this.publish();
          }
        }
      }
    })();
    this.readings.add(reading);
    void reading.finally(() => this.readings.delete(reading)).catch(() => {});
    try {
      const snapshots = (await handle.call(
        "list",
        { args: [] },
        { signal },
      )) as readonly PetRunSnapshot[];
      signal.throwIfAborted();
      if (this.key !== key || this.closed) return;
      this.activity.seed(snapshots);
      for (const event of buffered) this.activity.accept(event);
      initialized = true;
      this.publish();
    } catch (error) {
      const cancelled = signal.aborted;
      controller.abort();
      if (!cancelled) throw error;
    }
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.subscription?.abort();
    await this.catalog?.return?.();
    await Promise.allSettled([
      this.watching,
      this.refreshing,
      ...this.readings,
    ]);
  }
}
