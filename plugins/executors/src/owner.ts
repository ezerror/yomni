import { z } from "zod";
import type {
  PluginContext,
  ServiceCallScope,
  ServiceHandle,
} from "@anypal/contracts/plugin";
import type {
  ConversationExecutorCatalog,
  ConversationExecutorDefinition,
  ConversationExecutorRef,
  ConversationExecutorSourceCatalog,
} from "@anypal/contracts";
import { EXECUTOR_SOURCE_CONTRACT } from "@anypal/contracts";
import { item, definition } from "./schemas";

interface Source {
  readonly id: string;
  readonly owner: string;
  readonly title: string;
  readonly generation: number;
  readonly version: string;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly demandable: boolean;
  readonly state: string;
}
interface SourceSubscription {
  readonly key: string;
  readonly controller: AbortController;
  events?: AsyncIterableIterator<unknown>;
}
const catalog = z
  .object({
    title: z.string().min(1).max(160),
    settings: z.boolean().optional(),
    panelId: z.string().min(1).max(200).optional(),
    items: z.array(item).max(200),
  })
  .strict();

/** The catalog owns discovery and validation. Definitions and preferences stay with each source. */
export class ExecutorCatalog {
  constructor(private readonly host: PluginContext) {}
  private sourceMetadata(): Source[] {
    return (this.host.catalog?.list() ?? []).flatMap((row) =>
      Object.entries(row.manifest.provides ?? {})
        .filter(
          ([id, offer]) =>
            id.startsWith(row.manifest.id + ".") &&
            offer.contract === EXECUTOR_SOURCE_CONTRACT.contract &&
            offer.apiVersion === 1 &&
            (offer.transport ?? "clone") === "clone",
        )
        .map(([id]) => ({
          id,
          owner: row.manifest.id,
          title: row.manifest.name,
          generation: row.generation,
          version: row.manifest.version,
          enabled: row.enabled,
          available: row.available,
          demandable: row.demandable,
          state: row.state,
        })),
    );
  }
  private sources(): Source[] {
    return this.sourceMetadata().filter(
      (source) => source.enabled && (source.available || source.demandable),
    );
  }
  subscribe(
    emit: (value: unknown) => void,
    scope: ServiceCallScope,
  ): () => void {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.host.signal,
      controller.signal,
      ...(scope.signal ? [scope.signal] : []),
    ]);
    signal.throwIfAborted();
    const directory = this.host.catalog!.changes(signal);
    const subscriptions = new Map<string, SourceSubscription>();
    let metadata = "";
    let closed = false;
    const stop = (subscription: SourceSubscription) => {
      subscription.controller.abort();
      void subscription.events?.return?.().catch(() => {});
    };
    const reconcile = (notify: boolean) => {
      const sources = this.sourceMetadata().sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      const next = JSON.stringify(sources);
      const changed = next !== metadata;
      metadata = next;
      const active = sources.filter(
        (source) => source.enabled && (source.available || source.demandable),
      );
      for (const [id, subscription] of subscriptions) {
        const source = active.find((entry) => entry.id === id);
        if (!source || JSON.stringify(source) !== subscription.key) {
          subscriptions.delete(id);
          stop(subscription);
        }
      }
      for (const source of active) {
        if (subscriptions.has(source.id)) continue;
        const subscription: SourceSubscription = {
          key: JSON.stringify(source),
          controller: new AbortController(),
        };
        subscriptions.set(source.id, subscription);
        const sourceSignal = AbortSignal.any([
          signal,
          subscription.controller.signal,
        ]);
        void (async () => {
          try {
            const context = { ...scope, signal: sourceSignal };
            const selected = await this.select(source, context);
            sourceSignal.throwIfAborted();
            const events = selected.handle.subscribe("changed", context);
            subscription.events = events;
            for await (const value of events) {
              if (!sourceSignal.aborted) emit(value);
            }
          } catch {
            // Availability changes reconnect through the public catalog.
          }
        })();
      }
      if (notify && changed) emit({});
    };
    const close = () => {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", close);
      controller.abort();
      for (const subscription of subscriptions.values()) stop(subscription);
      subscriptions.clear();
      void directory.return?.().catch(() => {});
    };
    signal.addEventListener("abort", close, { once: true });
    reconcile(false);
    void (async () => {
      try {
        for await (const _revision of directory) {
          if (!signal.aborted) reconcile(true);
        }
      } catch {
        // The subscription follows its caller and catalog owner lifetimes.
      } finally {
        close();
      }
    })();
    return close;
  }
  private async select(
    source: Source,
    scope: ServiceCallScope,
  ): Promise<{ handle: ServiceHandle; generation: number }> {
    const signal = scope.signal ?? this.host.signal;
    signal.throwIfAborted();
    const initial = this.host
      .catalog!.list()
      .find((row) => row.manifest.id === source.owner);
    if (!initial?.enabled || (!initial.available && !initial.demandable))
      throw new Error("Enable the selected agent source before continuing");
    const handle = await this.host.selectService!(
      "sources",
      { provider: source.owner, service: source.id },
      { ...scope, signal },
    );
    const generation = this.host
      .catalog!.list()
      .find((row) => row.manifest.id === source.owner)?.generation;
    if (generation === undefined)
      throw new Error("Refresh the agent catalog and select this agent again");
    return { handle, generation };
  }
  private assert(source: Source, generation: number, signal?: AbortSignal) {
    (signal ?? this.host.signal).throwIfAborted();
    const current = this.host
      .catalog!.list()
      .find((row) => row.manifest.id === source.owner);
    if (!current?.available || current.generation !== generation)
      throw new Error(
        "The agent source changed; refresh the catalog and select it again",
      );
  }
  async list(scope: ServiceCallScope): Promise<ConversationExecutorCatalog> {
    const sources = this.sources();
    const results = await Promise.allSettled(
      sources.map(async (source) => {
        const selected = await this.select(source, scope);
        const value = catalog.parse(
          await selected.handle.call("list", {}, scope),
        );
        this.assert(source, selected.generation, scope.signal);
        if (
          new Set(value.items.map((entry) => entry.id)).size !==
          value.items.length
        )
          throw new Error("This agent source contains duplicate entries");
        return value as ConversationExecutorSourceCatalog;
      }),
    );
    (scope.signal ?? this.host.signal).throwIfAborted();
    return {
      items: results.flatMap((result, index) =>
        result.status === "fulfilled"
          ? result.value.items.map((value) => ({
              ...value,
              reference: { source: sources[index]!.id, id: value.id },
            }))
          : [],
      ),
      managers: results.flatMap<
        ConversationExecutorCatalog["managers"][number]
      >((result, index) => {
        if (result.status !== "fulfilled") return [];
        const source = sources[index]!,
          value = result.value;
        if (value.settings)
          return [
            { source: source.id, title: value.title, settingsId: source.owner },
          ];
        return value.panelId?.startsWith(source.owner + ".")
          ? [{ source: source.id, title: value.title, panelId: value.panelId }]
          : [];
      }),
      unavailable: results.flatMap((result, index) =>
        result.status === "rejected" ? [sources[index]!.title] : [],
      ),
    };
  }
  async resolve(
    reference: ConversationExecutorRef,
    scope: ServiceCallScope,
  ): Promise<{ owner: string; definition: ConversationExecutorDefinition }> {
    const source = this.sources().find(
      (source) => source.id === reference.source,
    );
    if (!source)
      throw new Error("Enable this agent source or select another agent");
    const selected = await this.select(source, scope);
    const value = definition.parse(
      await selected.handle.call("resolve", { id: reference.id }, scope),
    );
    this.assert(source, selected.generation, scope.signal);
    if (
      value.id !== reference.id ||
      (value.kind !== "default" && !value.role) ||
      (value.kind === "default" && (value.role || value.members?.length))
    )
      throw new Error(
        "Check the selected agent's configuration before running it",
      );
    if (
      new Set(value.members?.map((member) => member.id)).size !==
      (value.members?.length ?? 0)
    )
      throw new Error("Remove duplicate team members before running this team");
    return {
      owner: source.owner,
      definition: value as ConversationExecutorDefinition,
    };
  }
}
