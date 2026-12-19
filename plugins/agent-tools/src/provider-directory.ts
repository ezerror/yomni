import { isDeepStrictEqual } from "node:util";
import type {
  ToolContribution,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import type {
  PluginCatalogEntry,
  PluginContext,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import {
  TOOL_PROVIDER_CONTRACT,
  type ToolProviderCatalog,
  type ToolProviderContext,
  type ToolProviderExecutionEvent,
  type ToolProviderPreparation,
  type ToolProviderValidation,
} from "@yomni/contracts/tool-provider";
import {
  ToolRegistry,
  validateToolDefinition,
  type RegisteredTool,
} from "@yomni/tool-runtime";
import type { ToolAuthorizations } from "./authorizations";
import type { ToolAuthorizationPhase } from "@yomni/contracts/tool-provider";
interface Provider {
  readonly owner: string;
  readonly version: string;
  readonly service: string;
  readonly staticDefinitions: readonly ToolDefinition[] | undefined;
  definitions: readonly ToolDefinition[];
  generation: number;
  revision: string | undefined;
  declarations: (() => void)[];
  proxies: (() => void)[];
  reserved: readonly string[];
  controller?: AbortController;
  validated?: ToolProviderCatalog;
  handle?: ServiceHandle;
  demand?: Promise<void>;
  authorization?: readonly string[];
}
interface Source {
  readonly provider: Provider;
  readonly handle: ServiceHandle;
  readonly generation: number;
  readonly revision: string;
  readonly signal: AbortSignal;
}
export function contextData(context: ToolContext) {
  const { signal: _signal, reportProgress: _progress, ...value } = context;
  return value;
}
function scope(context: ToolContext) {
  return {
    ...(context.projectId ? { projectId: context.projectId } : {}),
    sessionId: context.sessionId,
    signal: context.signal,
  };
}
/** One protocol for passive static declarations and runtime-discovered, revision-pinned catalogs. */
export class ToolProviderDirectory {
  private readonly providers = new Map<string, Provider>();
  private readonly sources = new WeakMap<ToolContribution, Source>();
  private readonly problems = new Map<string, string>();
  private catalogRevision: number | undefined;
  private catalogDirty = true;
  private readonly exclusions = new Map<string, boolean>();
  // One immutable directory snapshot per catalog refresh; per-tool predicates never clone the whole plugin graph.
  private rows = new Map<string, PluginCatalogEntry>();
  private readonly activationSignal: AbortSignal;
  private subscription: AsyncIterableIterator<number> | undefined;
  private watching: Promise<void> | undefined;
  constructor(
    private readonly host: PluginContext,
    readonly registry: ToolRegistry,
    private readonly authorizations: ToolAuthorizations,
    private readonly changed: () => void,
    private catalogContext?: ToolProviderContext,
    signal?: AbortSignal,
    private readonly excluded: (owner: string) => boolean = () => false,
  ) {
    this.activationSignal = AbortSignal.any([
      host.signal,
      ...(signal ? [signal] : []),
    ]);
  }
  setContext(context: ToolProviderContext) {
    this.catalogContext = context;
  }
  private catalogScope(signal: AbortSignal) {
    return {
      ...(this.catalogContext?.projectId
        ? { projectId: this.catalogContext.projectId }
        : {}),
      ...(this.catalogContext?.sessionId
        ? { sessionId: this.catalogContext.sessionId }
        : {}),
      signal,
    };
  }
  async initialize() {
    if (!this.host.catalog || !this.host.selectService)
      throw new Error(
        "Update the plugin host to support tool provider discovery",
      );
    this.subscription = this.host.catalog.changes(this.activationSignal);
    const next = this.subscription.next();
    // The new scope is private until initialize resolves. Seeding its
    // declarations does not invalidate other sessions or approval menus.
    this.refresh(false);
    this.watching = (async () => {
      let item = await next;
      while (!item.done) {
        this.refresh();
        item = await this.subscription!.next();
      }
    })();
    void this.watching.catch(() => {});
  }
  private row(owner: string) {
    return this.rows.get(owner);
  }
  issues() {
    return [...this.problems].map(([owner, message]) => ({ owner, message }));
  }
  private usable(provider: Provider) {
    const row = this.row(provider.owner);
    return (
      !this.excluded(provider.owner) &&
      !!row?.enabled &&
      (row.available || row.demandable)
    );
  }
  private fresh(source: Source) {
    const row = this.row(source.provider.owner);
    return (
      !source.signal.aborted &&
      this.providers.get(source.provider.owner) === source.provider &&
      row?.available === true &&
      row.generation === source.generation &&
      source.provider.revision === source.revision &&
      this.usable(source.provider)
    );
  }
  private retire(provider: Provider) {
    provider.controller?.abort(
      new Error("Tool provider catalog was withdrawn"),
    );
    delete provider.controller;
    for (const dispose of provider.proxies.splice(0).reverse()) dispose();
    delete provider.handle;
  }
  private clearDeclarations(provider: Provider) {
    for (const dispose of provider.declarations.splice(0).reverse()) dispose();
    provider.reserved = [];
  }
  private remove(provider: Provider) {
    this.retire(provider);
    this.clearDeclarations(provider);
    this.providers.delete(provider.owner);
    this.exclusions.delete(provider.owner);
  }
  refresh(notify = true) {
    const revision = this.host.catalog?.revision;
    const scan =
      this.catalogDirty ||
      revision === undefined ||
      revision !== this.catalogRevision;
    const previousRows = this.rows;
    const rows = new Map(
      (scan
        ? (this.host.catalog?.list() ?? [])
        : [...this.providers.keys()].flatMap(
            (owner) => this.host.catalog?.list(owner) ?? [],
          )
      ).map((row) => [row.manifest.id, row]),
    );
    this.rows = rows;
    this.catalogRevision = revision;
    this.catalogDirty = false;
    let changed = false;
    for (const provider of [...this.providers.values()]) {
      const row = rows.get(provider.owner),
        previous = previousRows.get(provider.owner),
        offer = row?.manifest.provides?.[provider.service];
      const excluded = this.excluded(provider.owner);
      changed ||=
        previous?.generation !== row?.generation ||
        previous?.enabled !== row?.enabled ||
        previous?.available !== row?.available ||
        previous?.demandable !== row?.demandable ||
        !isDeepStrictEqual(
          previous?.grantedPermissions,
          row?.grantedPermissions,
        ) ||
        this.exclusions.get(provider.owner) !== excluded;
      this.exclusions.set(provider.owner, excluded);
      if (
        !row ||
        row.manifest.version !== provider.version ||
        (previous?.manifest !== row.manifest &&
          !isDeepStrictEqual(
            row.manifest.tools?.length ? row.manifest.tools : undefined,
            provider.staticDefinitions,
          )) ||
        offer?.contract !== TOOL_PROVIDER_CONTRACT.contract ||
        offer.apiVersion !== 1 ||
        offer.transport !== "reference"
      ) {
        this.remove(provider);
        changed = true;
      } else if (
        !row.available ||
        row.generation !== provider.generation ||
        excluded ||
        provider.authorization?.some(
          (permission) => !this.host.grantedPermissions.has(permission),
        )
      ) {
        changed ||=
          provider.handle !== undefined || provider.controller !== undefined;
        this.retire(provider);
        provider.generation = row.generation;
        if (!provider.staticDefinitions) {
          this.clearDeclarations(provider);
          provider.definitions = [];
          provider.revision = undefined;
        }
      }
    }
    for (const row of rows.values()) {
      if (this.providers.has(row.manifest.id)) continue;
      const offers = Object.entries(row.manifest.provides ?? {}).filter(
        ([, offer]) =>
          offer.contract === TOOL_PROVIDER_CONTRACT.contract &&
          offer.apiVersion === 1 &&
          offer.transport === "reference",
      );
      if (offers.length !== 1) continue;
      const definitions = row.manifest.tools?.length
        ? structuredClone(row.manifest.tools)
        : undefined;
      this.providers.set(row.manifest.id, {
        owner: row.manifest.id,
        version: row.manifest.version,
        service: offers[0]![0],
        staticDefinitions: definitions,
        definitions: definitions ?? [],
        generation: row.generation,
        revision: undefined,
        declarations: [],
        proxies: [],
        reserved: [],
      });
      this.exclusions.set(row.manifest.id, this.excluded(row.manifest.id));
      changed = true;
    }
    if (!changed) return;
    this.reserve();
    if (notify) this.changed();
  }
  private reserve() {
    this.problems.clear();
    const names = new Map<string, number>();
    for (const provider of this.providers.values())
      if (this.usable(provider))
        for (const tool of provider.definitions)
          names.set(tool.id, (names.get(tool.id) ?? 0) + 1);
    // Withdraw every affected reservation first; no provider wins a conflicting name by iteration order.
    const updates: { provider: Provider; ids: readonly string[] }[] = [];
    for (const provider of this.providers.values()) {
      const row = this.row(provider.owner);
      const ids = row?.enabled
        ? provider.definitions
            .filter((tool) => (names.get(tool.id) ?? 0) < 2)
            .map((tool) => tool.id)
        : [];
      if (provider.definitions.some((tool) => (names.get(tool.id) ?? 0) > 1))
        this.problems.set(
          provider.owner,
          "Tool names conflict with another enabled provider; disable one provider or update its tool names",
        );
      if (!isDeepStrictEqual(provider.reserved, ids)) {
        this.retire(provider);
        this.clearDeclarations(provider);
        updates.push({ provider, ids });
      }
    }
    for (const { provider, ids } of updates) {
      provider.reserved = ids;
      try {
        for (const definition of provider.definitions.filter((tool) =>
          ids.includes(tool.id),
        ))
          provider.declarations.push(
            this.registry.declare(
              provider.owner,
              definition,
              provider.version,
              {
                available: () =>
                  this.usable(provider) &&
                  (!this.row(provider.owner)?.available ||
                    definition.requiredPermissions.every(
                      (permission) =>
                        this.row(provider.owner)?.grantedPermissions.includes(
                          permission,
                        ) ?? false,
                    )),
                activate: (context) => this.activate(provider, context),
              },
            ),
          );
      } catch {
        this.clearDeclarations(provider);
        this.problems.set(
          provider.owner,
          "Update this plugin's invalid tool declarations",
        );
      }
    }
  }
  private async select(provider: Provider): Promise<ServiceHandle> {
    if (provider.handle) return provider.handle;
    const handle = await this.host.selectService!(
      "toolProviders",
      { provider: provider.owner, service: provider.service },
      this.catalogScope(this.activationSignal),
    );
    this.activationSignal.throwIfAborted();
    this.refresh();
    const row = this.row(provider.owner);
    if (this.providers.get(provider.owner) !== provider || !row?.available)
      throw new Error("Tool provider changed while loading");
    provider.generation = row.generation;
    provider.handle = handle;
    provider.authorization = [...this.host.grantedPermissions];
    return handle;
  }
  private async readCatalog(
    provider: Provider,
    handle: ServiceHandle,
    signal: AbortSignal,
  ): Promise<ToolProviderCatalog> {
    const raw = structuredClone(
      await handle.call(
        "catalog",
        !provider.staticDefinitions && this.catalogContext
          ? { context: this.catalogContext }
          : {},
        this.catalogScope(signal),
      ),
    ) as ToolProviderCatalog;
    if (
      !raw ||
      typeof raw.revision !== "string" ||
      !raw.revision ||
      !Array.isArray(raw.definitions)
    )
      throw new Error(
        "Update this tool provider to return a revision and validated definitions",
      );
    const row = this.row(provider.owner);
    if (!row?.available || row.generation !== provider.generation)
      throw new Error("Tool provider changed while reading its catalog");
    const definitions =
      provider.validated &&
      isDeepStrictEqual(provider.validated.definitions, raw.definitions)
        ? provider.validated.definitions
        : raw.definitions.map(validateToolDefinition);
    if (
      new Set(definitions.map((tool) => tool.id)).size !== definitions.length ||
      definitions.some(
        (tool) =>
          !tool.requiredPermissions.every(
            (permission) =>
              row.manifest.permissions.includes(permission) &&
              row.grantedPermissions.includes(permission),
          ),
      )
    )
      throw new Error(
        "Tool catalog requires undeclared or unavailable provider permissions",
      );
    if (provider.staticDefinitions) {
      const expected = provider.staticDefinitions;
      if (!isDeepStrictEqual(definitions, expected))
        throw new Error(
          "Tool provider definitions differ from its public manifest",
        );
    }
    provider.validated = { revision: raw.revision, definitions };
    return provider.validated;
  }
  private acceptCatalog(provider: Provider, value: ToolProviderCatalog) {
    if (
      provider.revision === value.revision &&
      isDeepStrictEqual(provider.definitions, value.definitions)
    )
      return;
    // Static declarations remain the same reservation during first activation.
    const changed =
      provider.revision !== undefined ||
      (!provider.staticDefinitions &&
        !isDeepStrictEqual(provider.definitions, value.definitions));
    if (changed) {
      this.retire(provider);
      this.clearDeclarations(provider);
    }
    provider.revision = value.revision;
    if (!provider.staticDefinitions) provider.definitions = value.definitions;
    // First contact with an empty dynamic provider (or an unchanged
    // static declaration) establishes its revision, but doesn't alter any
    // reservations. Publishing it would refresh every open approval menu.
    if (!changed && !this.problems.has(provider.owner)) return;
    this.reserve();
    this.changed();
  }
  /** Dynamic providers load only when an actual consumer requests a tool catalog. */
  async discover(signal: AbortSignal) {
    this.refresh();
    await Promise.all(
      [...this.providers.values()]
        .filter(
          (provider) => !provider.staticDefinitions && this.usable(provider),
        )
        .map(async (provider) => {
          try {
            const handle = await this.select(provider);
            const catalog = await this.readCatalog(provider, handle, signal);
            signal.throwIfAborted();
            this.acceptCatalog(provider, catalog);
            if (this.row(provider.owner)?.available) provider.handle = handle;
          } catch (error) {
            signal.throwIfAborted();
            this.retire(provider);
            this.clearDeclarations(provider);
            provider.definitions = [];
            provider.revision = undefined;
            this.problems.set(
              provider.owner,
              error instanceof Error
                ? error.message
                : "Reconnect this tool provider and retry",
            );
          }
        }),
    );
  }
  private async current(source: Source, context: ToolContext) {
    this.refresh();
    if (!this.fresh(source))
      throw new Error("Tool provider is no longer available");
    const catalog = await this.readCatalog(
      source.provider,
      source.handle,
      context.signal,
    );
    if (
      catalog.revision !== source.revision ||
      !isDeepStrictEqual(catalog.definitions, source.provider.definitions)
    ) {
      this.acceptCatalog(source.provider, catalog);
      throw new Error(
        "Tool catalog changed; read the current catalog and prepare the call again",
      );
    }
    if (!this.fresh(source))
      throw new Error("Tool provider changed during catalog validation");
  }
  private async activate(provider: Provider, context: ToolContext) {
    context.signal.throwIfAborted();
    if (!this.usable(provider))
      throw new Error(
        "Enable this tool provider and its declared permissions first",
      );
    if (!provider.proxies.length) {
      provider.demand ??= (async () => {
        const handle = await this.select(provider);
        const catalog = await this.readCatalog(
          provider,
          handle,
          this.activationSignal,
        );
        this.acceptCatalog(provider, catalog);
        provider.handle = handle;
        if (
          this.providers.get(provider.owner) !== provider ||
          !this.usable(provider)
        )
          throw new Error("Tool provider changed while loading");
        const controller = new AbortController();
        provider.controller = controller;
        for (const definition of provider.definitions.filter((tool) =>
          provider.reserved.includes(tool.id),
        )) {
          const source: Source = {
            provider,
            handle,
            generation: provider.generation,
            revision: catalog.revision,
            signal: controller.signal,
          };
          const contribution = this.proxy(source, definition);
          this.sources.set(contribution, source);
          provider.proxies.push(
            this.registry.register(
              provider.owner,
              contribution,
              provider.version,
            ),
          );
        }
        this.changed();
      })().finally(() => {
        delete provider.demand;
      });
      await provider.demand;
    }
    context.signal.throwIfAborted();
  }
  private proxy(source: Source, definition: ToolDefinition): ToolContribution {
    const prepared = new Map<string, ToolProviderPreparation>();
    const key = (context: ToolContext) =>
      JSON.stringify([context.sessionId, context.runId, context.toolCallId]);
    const request = (context: ToolContext) => ({
      tool: definition.id,
      context: contextData(context),
      revision: source.revision,
    });
    const authorized = (
      phase: ToolAuthorizationPhase,
      context: ToolContext,
      input?: unknown,
      preparedId?: string,
      approvalVersion?: string,
    ) => {
      const operation = {
        ...request(context),
        phase,
        ...(input === undefined ? {} : { input }),
        ...(preparedId === undefined ? {} : { preparedId }),
        ...(approvalVersion === undefined ? {} : { approvalVersion }),
      };
      const authorization = this.authorizations.issue(operation, {
        owner: source.provider.owner,
        generation: source.generation,
        definition,
        signal: AbortSignal.any([
          source.signal,
          this.registry.currentContext()?.signal ?? context.signal,
        ]),
        available: () => this.fresh(source),
      });
      const { phase: _phase, input: operationInput, ...base } = operation;
      const payload =
        phase === "execute" || phase === "preview"
          ? base
          : {
              ...base,
              ...(operationInput === undefined
                ? {}
                : { input: operationInput }),
            };
      return { ...payload, authorization };
    };
    const call = async (
      phase: Exclude<ToolAuthorizationPhase, "execute">,
      context: ToolContext,
      input?: unknown,
      extras: object = {},
    ) => {
      const payload = authorized(phase, context, input);
      try {
        return await source.handle.call(
          phase,
          { ...payload, ...extras },
          scope(context),
        );
      } finally {
        this.authorizations.discard(payload.authorization);
      }
    };
    const contribution: ToolContribution = {
      definition,
      isAvailable: () => this.fresh(source),
      ...(definition.workspaceEffects === "input"
        ? { hasWorkspaceEffects: () => true }
        : {}),
      prepare: async (input, context) => {
        await this.current(source, context);
        const validation = (await call(
          "validate",
          context,
          input,
        )) as ToolProviderValidation;
        if (!validation.available || !this.fresh(source))
          throw new Error("Tool is unavailable in this context");
        Object.defineProperty(contribution, "resultFormat", {
          configurable: true,
          value: validation.resultFormat,
        });
        const lifetime = AbortSignal.any([
          this.registry.currentContext()?.signal ?? context.signal,
          source.signal,
        ]);
        const value = (await call("prepare", context, input, {
          lifetime,
        })) as ToolProviderPreparation;
        const release = async () => {
          if (prepared.get(key(context))?.id === value.id)
            prepared.delete(key(context));
          await source.handle.call(
            "releasePrepared",
            { id: value.id },
            { ...scope(context), signal: this.activationSignal },
          );
        };
        try {
          await this.current(source, context);
          context.signal.throwIfAborted();
        } catch (error) {
          await release();
          throw error;
        }
        prepared.set(key(context), value);
        return {
          input: value.input,
          preview: value.preview,
          ...(value.restartSafeApproval === undefined
            ? {}
            : { restartSafeApproval: value.restartSafeApproval }),
          ...(value.approvalVersion === undefined ? {} : { approvalVersion: value.approvalVersion }),
          ...(value.approvalSignal instanceof AbortSignal ? { approvalSignal: value.approvalSignal } : {}),
          ...(value.executionTimeoutMs === undefined
            ? {}
            : { executionTimeoutMs: value.executionTimeoutMs }),
          dispose: () => {
            void release().catch(() => {});
          },
        };
      },
      execute: async (input, context) => {
        const preparation = prepared.get(key(context));
        if (!preparation) throw new Error("Prepare this tool again before executing it");
        await this.current(source, context); // Revalidate after approval, before invoking provider code.
        const payload = authorized("execute", context, input, preparation.id, preparation.approvalVersion);
        const stream = source.handle.stream(
          "execute",
          payload,
          scope(context),
        ) as AsyncIterableIterator<ToolProviderExecutionEvent>;
        let result: { value: unknown } | undefined;
        try {
          for await (const event of stream) {
            if (event.type === "progress")
              await context.reportProgress?.(event.message);
            else if (event.type === "result") result = event;
          }
          if (!result) throw new Error("Tool provider ended without a result");
          return result.value;
        } finally {
          await stream.return?.();
          this.authorizations.discard(payload.authorization);
        }
      },
      observeInputDelta: async (delta, context) => {
        await this.current(source, context);
        return call(
          "preview",
          context,
          { delta, reset: false },
          { delta },
        ) as ReturnType<NonNullable<ToolContribution["observeInputDelta"]>>;
      },
      clearInputPreview: (context) => {
        void call(
          "preview",
          context,
          { delta: "", reset: true },
          { delta: "", reset: true },
        ).catch(() => {});
      },
    };
    return contribution;
  }
  resultRevision(tool: RegisteredTool): string | undefined {
    const source = this.sources.get(tool.contribution);
    return source && this.fresh(source)
      ? JSON.stringify([
          source.provider.version,
          source.generation,
          source.revision,
        ])
      : undefined;
  }
  async verifyResult(
    source: RegisteredTool,
    input: unknown,
    context: ToolContext,
  ): Promise<boolean> {
    const bound = this.sources.get(source.contribution);
    if (!bound || !this.fresh(bound)) return false;
    await this.current(bound, context);
    const operation = {
      tool: source.contribution.definition.id,
      input,
      context: contextData(context),
      revision: bound.revision,
      phase: "resultAvailable" as const,
    };
    const authorization = this.authorizations.issue(operation, {
      owner: bound.provider.owner,
      generation: bound.generation,
      definition: source.contribution.definition,
      signal: AbortSignal.any([bound.signal, context.signal]),
      available: () => this.fresh(bound),
    });
    try {
      return (
        (await bound.handle.call(
          "resultAvailable",
          {
            tool: source.contribution.definition.id,
            input,
            context: contextData(context),
            revision: bound.revision,
            authorization,
          },
          scope(context),
        )) === true && this.fresh(bound)
      );
    } finally {
      this.authorizations.discard(authorization);
    }
  }
  signal(contribution: ToolContribution | undefined) {
    return contribution ? this.sources.get(contribution)?.signal : undefined;
  }
  async close() {
    await this.subscription?.return?.();
    await this.watching?.catch((error) => {
      if (!this.activationSignal.aborted) throw error;
    });
    for (const provider of [...this.providers.values()]) this.remove(provider);
  }
}
