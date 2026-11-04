import { isDeepStrictEqual } from "node:util";
import type {
  PluginContext,
  ServiceHandle,
  ToolContext,
  ToolHookContribution,
} from "@anypal/contracts";
import {
  TOOL_GUARDS_CONTRACT,
  TOOL_RESULTS_CONTRACT,
  type ToolHookCatalog,
  type ToolHookDefinition,
} from "@anypal/contracts/tool-provider";
import { validateToolHookDefinition } from "@anypal/plugin-sdk/tool-provider";
import type { ToolRegistry } from "@anypal/tool-runtime";
import { contextData } from "./provider-directory";

interface Group {
  readonly handle: ServiceHandle;
  readonly catalog: ToolHookCatalog;
}
interface Provider {
  readonly owner: string;
  readonly generation: number;
  readonly signature: readonly unknown[];
  readonly controller: AbortController;
  readonly dispose: () => void;
  readonly authorization: readonly string[];
}

/** Scope-local policy proxies; executable callbacks remain inside ordinary provider services. */
export class ToolHookDirectory {
  private readonly providers = new Map<string, Provider>();
  private candidates: readonly string[] = [];
  private catalogRevision: number | undefined;
  private catalogDirty = true;
  private subscription: AsyncIterableIterator<number> | undefined;
  private watching: Promise<void> | undefined;
  private queue = Promise.resolve();
  constructor(
    private readonly host: PluginContext,
    private readonly registry: ToolRegistry,
    private readonly signal: AbortSignal,
    private readonly excluded: (owner: string) => boolean = () => false,
  ) {}
  async initialize() {
    if (!this.host.catalog || !this.host.selectService)
      throw new Error("Update the host to support tool policy discovery");
    this.subscription = this.host.catalog.changes(this.signal);
    const next = this.subscription.next();
    this.refresh();
    this.watching = (async () => {
      let item = await next;
      while (!item.done) {
        this.refresh();
        item = await this.subscription!.next();
      }
    })();
    void this.watching.catch(() => {});
  }
  private remove(provider: Provider) {
    provider.controller.abort(new Error("Tool hook provider was withdrawn"));
    provider.dispose();
    this.providers.delete(provider.owner);
  }
  refresh() {
    const revision = this.host.catalog!.revision;
    if (
      this.catalogDirty ||
      revision === undefined ||
      revision !== this.catalogRevision
    ) {
      this.candidates = this.host
        .catalog!.list()
        .filter((row) =>
          Object.values(row.manifest.provides ?? {}).some(
            (offer) =>
              isDeepStrictEqual(offer, TOOL_GUARDS_CONTRACT) ||
              isDeepStrictEqual(offer, TOOL_RESULTS_CONTRACT),
          ),
        )
        .map((row) => row.manifest.id);
      this.catalogRevision = revision;
      this.catalogDirty = false;
    }
    for (const provider of this.providers.values()) {
      const row = this.host.catalog!.list(provider.owner)[0];
      if (
        !row?.available ||
        !row.enabled ||
        row.generation !== provider.generation ||
        this.excluded(provider.owner) ||
        provider.authorization.some(
          (permission) => !this.host.grantedPermissions.has(permission),
        )
      )
        this.remove(provider);
    }
  }
  ensure(context: ToolContext): Promise<void> {
    const work = this.queue.then(() => this.discover(context));
    this.queue = work.catch(() => {});
    return work;
  }
  private async group(
    owner: string,
    service: string,
    alias: string,
    context: ToolContext,
  ): Promise<Group> {
    const scope = {
      ...(context.projectId ? { projectId: context.projectId } : {}),
      sessionId: context.sessionId,
      signal: AbortSignal.any([context.signal, this.signal]),
    };
    const handle = await this.host.selectService!(
      alias,
      { provider: owner, service },
      { ...scope, signal: this.signal },
    );
    const raw = (await handle.call("catalog", {}, scope)) as ToolHookCatalog;
    if (
      !raw ||
      typeof raw.revision !== "string" ||
      !raw.revision ||
      !Array.isArray(raw.hooks) ||
      raw.hooks.length > 64 ||
      new Set(raw.hooks.map((hook) => hook.id)).size !== raw.hooks.length
    )
      throw new Error("Tool hook provider returned an invalid catalog");
    const catalog = structuredClone(raw);
    for (const definition of catalog.hooks)
      validateToolHookDefinition(definition);
    return { handle, catalog };
  }
  private async discover(context: ToolContext) {
    this.signal.throwIfAborted();
    context.signal.throwIfAborted();
    this.refresh();
    const present = new Set<string>();
    for (const owner of this.candidates) {
      const row = this.host.catalog!.list(owner)[0];
      if (
        !row ||
        !row.enabled ||
        (!row.available && !row.demandable) ||
        this.excluded(row.manifest.id)
      )
        continue;
      const groups: Partial<Record<"guard" | "result", Group>> = {};
      for (const [kind, contract, alias] of [
        ["guard", TOOL_GUARDS_CONTRACT, "toolGuards"],
        ["result", TOOL_RESULTS_CONTRACT, "toolResults"],
      ] as const) {
        const offers = Object.entries(row.manifest.provides ?? {}).filter(
          ([, offer]) => isDeepStrictEqual(offer, contract),
        );
        if (offers.length > 1)
          throw new Error("Choose one tool hook service per provider group");
        if (offers.length)
          groups[kind] = await this.group(
            row.manifest.id,
            offers[0]![0],
            alias,
            context,
          );
      }
      if (!groups.guard && !groups.result) continue;
      present.add(row.manifest.id);
      this.signal.throwIfAborted();
      context.signal.throwIfAborted();
      const current = this.host.catalog!.list(row.manifest.id)[0];
      if (!current?.available)
        throw new Error("Tool hook provider changed during discovery");
      const signature = [
        current.generation,
        current.manifest.version,
        current.manifest.provides,
        groups.guard?.catalog,
        groups.result?.catalog,
      ];
      const previous = this.providers.get(row.manifest.id);
      if (previous && isDeepStrictEqual(previous.signature, signature))
        continue;
      if (previous) this.remove(previous);
      const definitions = new Map<string, ToolHookDefinition>();
      for (const group of Object.values(groups))
        for (const definition of group.catalog.hooks) {
          if (
            definitions.has(definition.id) &&
            !isDeepStrictEqual(definitions.get(definition.id), definition)
          )
            throw new Error("Tool hook groups disagree about their definition");
          definitions.set(definition.id, definition);
        }
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, this.signal]);
      const available = () => {
        if (signal.aborted) return false;
        const entry = this.host.catalog!.list(row.manifest.id)[0];
        return (
          entry?.available === true && entry.generation === current.generation
        );
      };
      const invoke = async (
        kind: "guard" | "result",
        id: string,
        request: Parameters<NonNullable<ToolHookContribution["guard"]>>[0],
        content?: string,
      ) => {
        if (!available()) throw new Error("TOOL_HOOK_UNAVAILABLE");
        const group = groups[kind]!;
        const result = await group.handle.call(
          "invoke",
          {
            id,
            revision: group.catalog.revision,
            call: structuredClone(request.call),
            context: contextData(request.context),
            lifetime: request.context.signal,
            ...(kind === "result" ? { content } : {}),
          },
          {
            ...(request.context.projectId
              ? { projectId: request.context.projectId }
              : {}),
            sessionId: request.context.sessionId,
            signal: AbortSignal.any([request.context.signal, signal]),
          },
        );
        if (!available()) throw new Error("TOOL_HOOK_UNAVAILABLE");
        return result;
      };
      const hooks = [...definitions.values()].map(
        (definition): ToolHookContribution => ({
          ...definition,
          ...(groups.guard?.catalog.hooks.some(
            (hook) => hook.id === definition.id,
          )
            ? {
                guard: async (request) => {
                  const result = await invoke("guard", definition.id, request);
                  if (
                    result !== undefined &&
                    typeof result !== "boolean" &&
                    typeof result !== "string"
                  )
                    throw new Error("INVALID_TOOL_GUARD_DECISION");
                  return result;
                },
              }
            : {}),
          ...(groups.result?.catalog.hooks.some(
            (hook) => hook.id === definition.id,
          )
            ? {
                result: async (request) => {
                  await invoke(
                    "result",
                    definition.id,
                    request,
                    request.content,
                  );
                },
              }
            : {}),
        }),
      );
      const dispose = this.registry.hooks.register(
        row.manifest.id,
        hooks,
        signal,
        available,
      );
      this.providers.set(row.manifest.id, {
        owner: row.manifest.id,
        generation: current.generation,
        signature,
        controller,
        dispose,
        authorization: [...this.host.grantedPermissions],
      });
    }
    for (const provider of this.providers.values())
      if (!present.has(provider.owner)) this.remove(provider);
  }
  async close() {
    await this.subscription?.return?.();
    await this.watching?.catch((error) => {
      if (!this.signal.aborted) throw error;
    });
    await this.queue;
    for (const provider of this.providers.values()) this.remove(provider);
  }
}
