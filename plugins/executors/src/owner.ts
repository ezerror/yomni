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
  private sources(): Source[] {
    return (this.host.catalog?.list() ?? []).flatMap((row) =>
      !row.enabled || (!row.available && !row.demandable)
        ? []
        : Object.entries(row.manifest.provides ?? {})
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
            })),
    );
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
