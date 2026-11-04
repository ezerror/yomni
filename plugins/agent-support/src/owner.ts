import { CONVERSATION_WORKFLOW_CLEANUPS } from "@anypal/contracts/conversation-workflow";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  PluginCatalogEntry,
  PluginContext,
  ServiceCallContext,
  ServiceCallScope,
  ServiceHandle,
} from "@anypal/contracts/plugin";
import type {
  ContextSnippet,
  PromptDocumentBlock,
  PromptDocumentEdit,
  RunChangesSummary,
} from "@anypal/contracts/agent";
import {
  ContextRegistry,
  PromptSectionRegistry,
  PromptDocumentRegistry,
} from "@anypal/agent-support-runtime";
import {
  AGENT_SUPPORT_PROVIDER_CONTRACTS as contracts,
  type AgentSupportProviderKind,
  type AgentSupportContextRequest,
  type AgentSupportPromptRequest,
  type AgentSupportPromptHookRequest,
  type AgentSupportSessionCreated,
  type AgentSupportRunFinished,
  type AgentSupportChangesContext,
  type AgentSupportSessionDeleted,
  type AgentSupportObservation,
  type AgentSupportObservationGeneration,
  type AgentSupportSchedule,
  type AgentSupportWorkspaceContext,
  type AgentSupportWorkspaceEvent,
  type AgentSupportWorkspacePlan,
} from "@anypal/contracts/agent-support";
import { WorkflowCleanupReplayer } from "./workflow-cleanups";

interface Provider {
  readonly owner: string;
  readonly service: string;
  readonly kind: AgentSupportProviderKind;
  generation: number;
}
interface Selected extends Provider {
  readonly handle: ServiceHandle;
}
interface OwnedScope {
  readonly caller: string;
  readonly ownerSignal: AbortSignal;
  readonly key: string;
  readonly scope: ServiceCallScope;
  detach(): void;
}
interface ChangeCapture extends OwnedScope {
  readonly request: AgentSupportChangesContext;
  readonly captures: readonly {
    readonly provider: Selected;
    readonly id: string;
  }[];
  finishing?: Promise<readonly RunChangesSummary[]>;
  disposed: boolean;
}
interface WorkspacePlan extends OwnedScope {
  readonly provider: Selected;
  readonly providerId: string;
  readonly request: AgentSupportWorkspaceContext;
}
const key = (scope: {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly runId?: string;
}) => JSON.stringify([scope.projectId, scope.sessionId, scope.runId]);
function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Choose valid Agent support data");
  return input as Record<string, unknown>;
}
function text(input: unknown): string {
  if (typeof input !== "string" || !input)
    throw new Error("Choose a current Agent support resource");
  return input;
}

/** Owns orchestration, cleanup state and retained run resources. It does not own or start a project. */
export class AgentSupportOwner {
  private snapshot: readonly PluginCatalogEntry[] = [];
  private snapshotByOwner = new Map<string, PluginCatalogEntry>();
  private readonly providerIndex = new Map<
    AgentSupportProviderKind,
    readonly Provider[]
  >();
  private catalogRevision: number | undefined;
  private catalogRead = false;
  private readonly completionHandles = new Map<string, Selected>();
  private readonly changes = new Map<string, ChangeCapture>();
  private readonly plans = new Map<string, WorkspacePlan>();
  private readonly cleanupPending = new Map<string, Set<string>>();
  private readonly watchers = new AbortController();
  private watching: Promise<void> | undefined;
  private writes: Promise<void> = Promise.resolve();
  private readonly path: string;
  private readonly cleanupReplay: WorkflowCleanupReplayer;
  constructor(private readonly host: PluginContext) {
    this.path = join(host.storagePath, "pending-cleanups.json");
    this.cleanupReplay = new WorkflowCleanupReplayer(
      host,
      (owners) => this.persistPending("workflow-receipts", owners),
      async (owner, receipt, signal) => {
        const providers = this.providers("cleanups", undefined, {
          includePending: true,
        }).filter((provider) => provider.owner === owner);
        if (!providers.length) return false;
        const scope = {
          ...(receipt.projectId === undefined
            ? {}
            : { projectId: receipt.projectId }),
          sessionId: receipt.sessionId,
          signal,
        };
        try {
          for (const provider of providers) {
            const handle = await host.selectService!(
              "cleanups",
              { provider: provider.owner, service: provider.service },
              scope,
            );
            const { owners: _owners, ...event } = receipt;
            await handle.call("deliver", event, scope);
          }
          return true;
        } catch (error) {
          signal.throwIfAborted();
          console.warn("Conversation cleanup is pending", owner, error);
          return false;
        }
      },
    );
    host.lifetime.finalize(async (lease) => {
      const disposed = await Promise.allSettled(
        [...this.changes].map(([id, entry]) =>
          this.disposeCapture(id, entry, lease.signal),
        ),
      );
      this.clearPlans();
      await this.writes;
      const failures = disposed
        .filter(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        )
        .map((result) => result.reason);
      if (failures.length)
        throw new AggregateError(
          failures,
          "Run change captures did not close cleanly",
        );
    });
    host.lifetime.defer(async () => {
      this.watchers.abort();
      await this.watching;
      this.clearPlans();
      this.changes.clear();
      this.completionHandles.clear();
      await this.writes;
    });
  }
  async initialize(): Promise<void> {
    if (!this.host.catalog || !this.host.selectService)
      throw new Error(
        "Update the plugin platform before enabling Agent support",
      );
    await mkdir(this.host.storagePath, { recursive: true });
    try {
      const value: unknown = JSON.parse(await readFile(this.path, "utf8"));
      for (const [caller, owners] of Object.entries(object(value)))
        if (
          Array.isArray(owners) &&
          owners.every((owner) => typeof owner === "string")
        )
          this.cleanupPending.set(caller, new Set(owners));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.updateSnapshot();
    let cleanupRevision = this.cleanupRevision(this.snapshot);
    const signal = AbortSignal.any([this.watchers.signal, this.host.signal]);
    this.watching = (async () => {
      try {
        for await (const _revision of this.host.catalog!.changes(signal)) {
          signal.throwIfAborted();
          this.updateSnapshot();
          const next = this.cleanupRevision(this.snapshot);
          if (next !== cleanupRevision) {
            cleanupRevision = next;
            this.cleanupReplay.changed();
          }
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    })();
    void this.watching.catch((error) =>
      console.warn("Agent support catalog subscription ended", error),
    );
    this.cleanupReplay.changed();
  }
  private cleanupRevision(entries: readonly PluginCatalogEntry[]): string {
    return JSON.stringify(
      entries
        .filter(
          (entry) =>
            entry.manifest.id === this.host.pluginId ||
            Object.values(entry.manifest.provides ?? {}).some(
              (offer) =>
                offer.apiVersion === 1 &&
                [
                  contracts.cleanups.contract,
                  CONVERSATION_WORKFLOW_CLEANUPS.contract,
                ].includes(offer.contract),
            ),
        )
        .map((entry) => [
          entry.manifest.id,
          entry.generation,
          entry.enabled,
          entry.available,
          entry.demandable,
          entry.state,
          [...entry.grantedPermissions].sort(),
          entry.manifest.provides,
        ]),
    );
  }
  private updateSnapshot(): void {
    const catalog = this.host.catalog!;
    const revision = catalog.revision;
    if (
      this.catalogRead &&
      revision !== undefined &&
      revision === this.catalogRevision
    )
      return;
    this.snapshot = catalog.list();
    this.snapshotByOwner = new Map(
      this.snapshot.map((entry) => [entry.manifest.id, entry]),
    );
    this.providerIndex.clear();
    for (const kind of Object.keys(contracts) as AgentSupportProviderKind[]) {
      const providers = this.snapshot.flatMap((entry) =>
        Object.entries(entry.manifest.provides ?? {}).flatMap(
          ([service, offer]) =>
            offer.contract === contracts[kind].contract &&
            offer.apiVersion === 1 &&
            (offer.transport ?? "clone") === "clone"
              ? [
                  {
                    owner: entry.manifest.id,
                    service,
                    kind,
                    generation: entry.generation,
                  },
                ]
              : [],
        ),
      );
      providers.sort(
        (a, b) =>
          a.owner.localeCompare(b.owner) || a.service.localeCompare(b.service),
      );
      this.providerIndex.set(kind, providers);
    }
    this.catalogRevision = revision;
    this.catalogRead = true;
  }
  private currentEntry(owner: string, context?: ServiceCallContext) {
    return context?.finalization
      ? this.snapshotByOwner.get(owner)
      : this.host.catalog!.list(owner)[0];
  }
  private pending(owner: string) {
    return [...this.cleanupPending.values()].some((owners) =>
      owners.has(owner),
    );
  }
  private providers(
    kind: AgentSupportProviderKind,
    context?: ServiceCallContext,
    options: {
      readonly installed?: boolean;
      readonly includePending?: boolean;
    } = {},
  ): Provider[] {
    if (!context?.finalization) this.updateSnapshot();
    const entries = new Map<string, PluginCatalogEntry | undefined>();
    return (this.providerIndex.get(kind) ?? []).flatMap((provider) => {
      if (!entries.has(provider.owner))
        entries.set(provider.owner, this.currentEntry(provider.owner, context));
      const entry = entries.get(provider.owner);
      if (!entry) return [];
      if (
        !options.installed &&
        (!entry.enabled ||
          (!entry.available && !entry.demandable && !context?.finalization))
      )
        return [];
      if (!options.includePending && this.pending(entry.manifest.id)) return [];
      return [{ ...provider, generation: entry.generation }];
    });
  }
  private scope(
    context: ServiceCallContext,
    signal = context.signal,
  ): ServiceCallScope {
    return {
      ...(context.projectId === undefined
        ? {}
        : { projectId: context.projectId }),
      ...(context.sessionId === undefined
        ? {}
        : { sessionId: context.sessionId }),
      signal,
    };
  }
  private request<
    T extends { readonly projectId?: string; readonly sessionId: string },
  >(input: unknown, context: ServiceCallContext): T {
    const request = object(input);
    if (
      (request.projectId ?? undefined) !== context.projectId ||
      request.sessionId !== context.sessionId
    )
      throw new Error("Agent support data does not match its calling scope");
    context.signal.throwIfAborted();
    return structuredClone(request) as T;
  }
  private cacheKey(provider: Provider) {
    return JSON.stringify([
      provider.owner,
      provider.service,
      provider.generation,
    ]);
  }
  private async select(
    provider: Provider,
    context: ServiceCallContext,
  ): Promise<Selected> {
    if (context.finalization) {
      const selected = this.completionHandles.get(this.cacheKey(provider));
      if (!selected)
        throw new Error(
          "The previous support connection is unavailable for completion",
        );
      return selected;
    }
    const { signal: _signal, ...selectionScope } = this.scope(context);
    const handle = await this.host.selectService!(
      provider.kind,
      { provider: provider.owner, service: provider.service },
      selectionScope,
    );
    context.signal.throwIfAborted();
    const entry = this.currentEntry(provider.owner);
    if (!entry?.available)
      throw new Error("Enable the selected support provider and retry");
    const selected = { ...provider, generation: entry.generation, handle };
    provider.generation = selected.generation;
    this.completionHandles.set(this.cacheKey(selected), selected);
    return selected;
  }
  private available(provider: Provider, context: ServiceCallContext): boolean {
    if (context.signal.aborted) return false;
    if (context.finalization) {
      try {
        context.finalization.assertActive();
        return true;
      } catch {
        return false;
      }
    }
    const entry = this.currentEntry(provider.owner);
    return (
      !!entry &&
      entry.generation === provider.generation &&
      entry.enabled &&
      (entry.available || entry.demandable) &&
      !this.pending(provider.owner)
    );
  }
  private async call<T>(
    provider: Provider,
    method: string,
    input: unknown,
    context: ServiceCallContext,
  ): Promise<T> {
    const selected = await this.select(provider, context);
    const result = await selected.handle.call(
      method,
      input,
      this.scope(context),
    );
    if (!this.available(selected, context))
      throw new Error("The support provider changed. Retry the operation.");
    return result as T;
  }
  async collect(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<readonly ContextSnippet[]> {
    const request = this.request<AgentSupportContextRequest>(input, context);
    const providers = this.providers("context", context);
    const registry = new ContextRegistry((owner) =>
      providers
        .filter((provider) => provider.owner === owner)
        .some((provider) => this.available(provider, context)),
    );
    for (const owner of new Set(providers.map((provider) => provider.owner)))
      registry.register(
        owner,
        providers
          .filter((provider) => provider.owner === owner)
          .map((provider) => ({
            provide: (next) => {
              const {
                signal: _signal,
                toolVersions: _versions,
                ...data
              } = next;
              return this.call<readonly ContextSnippet[]>(
                provider,
                "collect",
                data,
                { ...context, signal: next.signal },
              ).catch((error) => {
                console.warn(
                  "Context provider unavailable",
                  provider.owner,
                  error,
                );
                throw error;
              });
            },
          })),
      );
    return registry.collect({ ...request, signal: context.signal });
  }
  async promptSections(input: unknown, context: ServiceCallContext) {
    const request = this.request<AgentSupportPromptRequest>(input, context);
    const providers = this.providers("prompts", context);
    const visibleTools = new Set(request.availableToolIds ?? []);
    const registry = new PromptSectionRegistry(
      (owner) =>
        providers
          .filter((provider) => provider.owner === owner)
          .some((provider) => this.available(provider, context)),
      (id) => visibleTools.has(id),
    );
    for (const owner of new Set(providers.map((provider) => provider.owner))) {
      const entry = this.currentEntry(owner, context)!;
      const declarations = entry.manifest.promptSections ?? [];
      const source = providers.find((provider) => provider.owner === owner)!;
      registry.register(
        owner,
        declarations,
        declarations
          .filter((item) => item.mode === "dynamic")
          .map((item) => ({
            id: item.id,
            provide: (next) => {
              const { signal: _signal, ...data } = next;
              return this.call<string | undefined>(
                source,
                "provide",
                { id: item.id, request: data },
                { ...context, signal: next.signal },
              );
            },
          })),
      );
    }
    return registry.collect({ ...request, signal: context.signal });
  }
  async inspectPromptDocuments(
    context: ServiceCallContext,
  ): Promise<readonly PromptDocumentBlock[]> {
    const policies: PromptDocumentBlock[] = [];
    for (const provider of this.providers("prompts", context)) {
      const catalog = await this.call<{
        readonly policy?: { readonly id: string; readonly text: string };
      }>(provider, "catalog", {}, context);
      if (!catalog.policy) continue;
      const policy = catalog.policy;
      if (!policy.id || typeof policy.text !== "string" || !policy.text.trim())
        throw new Error("The prompt provider returned an invalid policy");
      policies.push({
        owner: provider.owner,
        id: policy.id,
        text: policy.text,
        kind: "base",
      });
    }
    // Settings can have no conversation. An empty scope carries no invented session authority.
    const sessionId = context.sessionId ?? "";
    const sections = await this.promptSections(
      {
        ...(context.projectId === undefined
          ? {}
          : { projectId: context.projectId }),
        sessionId,
        runId: "",
      },
      { ...context, sessionId },
    );
    context.signal.throwIfAborted();
    return [
      ...policies,
      ...sections.map((section) => ({ ...section, kind: "guidance" as const })),
    ];
  }
  async transform(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<readonly PromptDocumentBlock[]> {
    const data = object(input);
    const request = this.request<AgentSupportPromptRequest>(
      data.request,
      context,
    );
    if (!Array.isArray(data.blocks))
      throw new Error("Choose a current prompt document");
    const providers = this.providers("promptEditor", context);
    const registry = new PromptDocumentRegistry((owner) =>
      providers
        .filter((provider) => provider.owner === owner)
        .some((provider) => this.available(provider, context)),
    );
    for (const provider of providers)
      registry.registerEditor(provider.owner, {
        edits: (next) =>
          this.call<readonly PromptDocumentEdit[]>(
            provider,
            "edits",
            {
              ...(request.projectId === undefined
                ? {}
                : { projectId: request.projectId }),
            },
            { ...context, signal: next.signal },
          ),
      });
    return registry.transform(
      data.blocks as unknown as readonly PromptDocumentBlock[],
      { ...request, signal: context.signal },
    );
  }
  private async hooks(
    kind: "hooks" | "lifecycle",
    context: ServiceCallContext,
  ) {
    const results = await Promise.all(
      this.providers(kind, context).map(async (provider) => {
        let hooks: readonly {
          readonly id: string;
          readonly order?: number;
          readonly sessionCreated?: boolean;
          readonly runFinished?: boolean;
        }[];
        try {
          hooks = await this.call(provider, "catalog", {}, context);
        } catch (error) {
          if (kind === "hooks") throw error;
          context.signal.throwIfAborted();
          console.warn("Lifecycle observer unavailable", provider.owner, error);
          return [];
        }
        if (
          !Array.isArray(hooks) ||
          hooks.some(
            (hook) =>
              !hook ||
              typeof hook.id !== "string" ||
              !/^[a-zA-Z0-9._-]+$/.test(hook.id) ||
              (hook.order !== undefined && !Number.isSafeInteger(hook.order)),
          )
        )
          throw new Error(
            "The support provider returned invalid hook declarations",
          );
        return hooks.map((hook) => ({ provider, hook }));
      }),
    );
    return results
      .flat()
      .sort(
        (a, b) =>
          (a.hook.order ?? 0) - (b.hook.order ?? 0) ||
          a.provider.owner.localeCompare(b.provider.owner) ||
          a.hook.id.localeCompare(b.hook.id),
      );
  }
  async beforePrompt(input: unknown, context: ServiceCallContext) {
    const request = this.request<AgentSupportPromptHookRequest>(input, context);
    for (const { provider, hook } of await this.hooks("hooks", context)) {
      const decision = await this.call<{
        readonly allowed: boolean;
        readonly reason?: string;
      }>(provider, "beforePrompt", { id: hook.id, request }, context);
      if (
        !decision ||
        typeof decision.allowed !== "boolean" ||
        (!decision.allowed &&
          (typeof decision.reason !== "string" || !decision.reason.trim()))
      )
        throw new Error(
          "The support provider returned an invalid prompt decision",
        );
      if (!decision.allowed)
        return { allowed: false as const, reason: decision.reason! };
    }
    return { allowed: true as const };
  }
  async lifecycle(
    kind: "sessionCreated" | "runFinished",
    input: unknown,
    context: ServiceCallContext,
  ): Promise<void> {
    const event = this.request<
      AgentSupportSessionCreated | AgentSupportRunFinished
    >(input, context);
    const hooks = await this.hooks("lifecycle", context);
    await Promise.allSettled(
      hooks
        .filter(({ hook }) => hook[kind])
        .map(({ provider, hook }) =>
          this.call(provider, kind, { id: hook.id, event }, context),
        ),
    );
  }
  private owned(
    request: {
      readonly projectId?: string;
      readonly sessionId: string;
      readonly runId: string;
    },
    context: ServiceCallContext,
    dispose: () => void,
  ): OwnedScope {
    if (!context.ownerSignal)
      throw new Error("Run resources require a calling plugin activation");
    context.ownerSignal.throwIfAborted();
    context.ownerSignal.addEventListener("abort", dispose, { once: true });
    return {
      caller: context.caller,
      ownerSignal: context.ownerSignal,
      key: key(request),
      scope: {
        ...(context.projectId === undefined
          ? {}
          : { projectId: context.projectId }),
        ...(context.sessionId === undefined
          ? {}
          : { sessionId: context.sessionId }),
      },
      detach: () => context.ownerSignal!.removeEventListener("abort", dispose),
    };
  }
  private assertOwned(
    entry: OwnedScope | undefined,
    context: ServiceCallContext,
  ): asserts entry is OwnedScope {
    if (
      !entry ||
      entry.caller !== context.caller ||
      entry.ownerSignal !== context.ownerSignal ||
      entry.scope.projectId !== context.projectId ||
      entry.scope.sessionId !== context.sessionId
    )
      throw new Error(
        "This run resource is unavailable for the calling plugin and scope",
      );
    entry.ownerSignal.throwIfAborted();
  }
  async begin(input: unknown, context: ServiceCallContext) {
    const request = this.request<AgentSupportChangesContext>(input, context);
    if (typeof request.runId !== "string" || !request.runId)
      throw new Error("Choose a current run");
    const captures: { provider: Selected; id: string }[] = [];
    try {
      await Promise.allSettled(
        this.providers("changes", context).map(async (provider) => {
          let selected: Selected | undefined;
          let id: string | undefined;
          try {
            selected = await this.select(provider, context);
            const result = (await selected.handle.call(
              "begin",
              request,
              this.scope(context),
            )) as { readonly id?: string };
            if (result.id) {
              id = text(result.id);
              captures.push({ provider: selected, id });
            }
            context.signal.throwIfAborted();
          } catch (error) {
            if (context.signal.aborted) throw error;
            console.warn(
              "Workspace change capture unavailable",
              provider.owner,
              error,
            );
          }
        }),
      );
      context.signal.throwIfAborted();
      const id = randomUUID();
      let entry: ChangeCapture;
      const owned = this.owned(request, context, () => {
        void this.disposeCapture(id, entry).catch((error) =>
          console.warn("Run change cleanup unavailable", error),
        );
      });
      entry = { ...owned, request, captures, disposed: false };
      this.changes.set(id, entry);
      return { id };
    } catch (error) {
      await Promise.allSettled(
        captures.map(({ provider, id }) =>
          provider.handle.call(
            "dispose",
            { id },
            {
              ...this.scope(context),
              signal: this.host.lifetime.revokedSignal,
            },
          ),
        ),
      );
      throw error;
    }
  }
  async finish(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<readonly RunChangesSummary[]> {
    const id = text(object(input).id);
    const entry = this.changes.get(id);
    this.assertOwned(entry, context);
    if (entry.disposed)
      throw new Error("The run change capture was already released");
    if (entry.finishing) return entry.finishing;
    return (entry.finishing = Promise.all(
      entry.captures.map(async ({ provider, id }) => {
        try {
          const summary = (await provider.handle.call(
            "finish",
            { id },
            this.scope(context),
          )) as Omit<RunChangesSummary, "owner" | "runId"> | undefined;
          if (!summary?.files.length) return undefined;
          this.validateSummary(provider.owner, summary);
          return {
            ...summary,
            owner: provider.owner,
            runId: entry.request.runId,
          };
        } catch (error) {
          if (context.signal.aborted) throw error;
          console.warn(
            "Workspace change comparison unavailable",
            provider.owner,
            error,
          );
          return undefined;
        }
      }),
    ).then((values) =>
      values.filter((value): value is RunChangesSummary => !!value),
    ));
  }
  private validateSummary(
    owner: string,
    summary: Omit<RunChangesSummary, "owner" | "runId">,
  ) {
    if (
      typeof summary.panelId !== "string" ||
      !summary.panelId.startsWith(owner + ".") ||
      typeof summary.resource !== "string" ||
      !Array.isArray(summary.files) ||
      !Number.isSafeInteger(summary.added) ||
      summary.added < 0 ||
      !Number.isSafeInteger(summary.removed) ||
      summary.removed < 0
    )
      throw new Error("The provider returned invalid change metadata");
    for (const file of summary.files)
      if (
        !file ||
        typeof file.path !== "string" ||
        !file.path ||
        !["added", "modified", "deleted"].includes(file.status) ||
        !Number.isSafeInteger(file.added) ||
        file.added < 0 ||
        !Number.isSafeInteger(file.removed) ||
        file.removed < 0
      )
        throw new Error("The provider returned invalid file change metadata");
  }
  async dispose(input: unknown, context: ServiceCallContext) {
    const id = text(object(input).id);
    const entry = this.changes.get(id);
    if (!entry) return;
    this.assertOwned(entry, context);
    await this.disposeCapture(id, entry, context.signal);
  }
  private async disposeCapture(
    id: string,
    entry: ChangeCapture,
    signal = this.host.lifetime.revokedSignal,
  ) {
    if (entry.disposed) return;
    entry.disposed = true;
    entry.detach();
    this.changes.delete(id);
    await entry.finishing?.catch(() => {});
    const results = await Promise.allSettled(
      entry.captures.map(({ provider, id }) =>
        provider.handle.call("dispose", { id }, { ...entry.scope, signal }),
      ),
    );
    const failures = results
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected" &&
          !["UNAVAILABLE", "DISABLED"].includes(
            (result.reason as { code?: string })?.code ?? "",
          ),
      )
      .map((result) => result.reason);
    if (failures.length)
      throw new AggregateError(
        failures,
        "Run change captures did not close cleanly",
      );
  }
  cleanupOwners(context: ServiceCallContext) {
    return [
      ...new Set(
        this.providers("cleanups", context, {
          installed: true,
          includePending: true,
        }).map((provider) => provider.owner),
      ),
    ];
  }
  pendingOwners() {
    return [
      ...new Set(
        [...this.cleanupPending.values()].flatMap((owners) => [...owners]),
      ),
    ].sort();
  }
  async setPending(input: unknown, context: ServiceCallContext) {
    const owners = object(input).owners;
    if (
      !Array.isArray(owners) ||
      owners.some((owner) => typeof owner !== "string")
    )
      throw new Error("Choose valid pending cleanup providers");
    await this.persistPending(context.caller, owners as string[]);
  }
  private async persistPending(caller: string, owners: readonly string[]) {
    this.cleanupPending.set(caller, new Set(owners));
    const snapshot = Object.fromEntries(
      [...this.cleanupPending].map(([caller, pending]) => [
        caller,
        [...pending].sort(),
      ]),
    );
    const write = this.writes
      .catch(() => {})
      .then(async () => {
        const temporary = `${this.path}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(snapshot));
        await rename(temporary, this.path);
      });
    this.writes = write;
    await write;
  }
  async deliverCleanup(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<boolean> {
    const data = object(input);
    const owner = text(data.owner);
    const event = this.request<AgentSupportSessionDeleted>(data.event, context);
    const providers = this.providers("cleanups", context, {
      includePending: true,
    }).filter((provider) => provider.owner === owner);
    if (!providers.length) return false;
    try {
      for (const provider of providers) {
        const selected = await this.select(provider, context);
        await selected.handle.call("deliver", event, this.scope(context));
      }
      return true;
    } catch (error) {
      context.signal.throwIfAborted();
      console.warn("Conversation cleanup is pending", owner, error);
      return false;
    }
  }
  async observationOwners(
    context: ServiceCallContext,
  ): Promise<readonly string[]> {
    const results = await Promise.all(
      this.providers("observations", context).map(async (provider) => {
        const catalog = await this.call<{ readonly completed: boolean }>(
          provider,
          "catalog",
          {},
          context,
        );
        return catalog.completed ? provider.owner : undefined;
      }),
    );
    return [
      ...new Set(
        results.filter((value): value is string => value !== undefined),
      ),
    ];
  }
  async observe(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<"done" | "retry"> {
    const data = object(input);
    const owner = text(data.owner);
    const event = this.request<AgentSupportObservation>(data.event, context);
    const generation = object(
      data.generation,
    ) as unknown as AgentSupportObservationGeneration;
    const providers = this.providers("observations", context).filter(
      (provider) => provider.owner === owner,
    );
    if (!providers.length) return "retry";
    const results = await Promise.allSettled(
      providers.map((provider) =>
        this.call(provider, "deliver", { event, generation }, context),
      ),
    );
    context.signal.throwIfAborted();
    return results.some((result) => result.status === "rejected")
      ? "retry"
      : "done";
  }
  async schedule(input: unknown, context: ServiceCallContext): Promise<void> {
    const items = object(input).items;
    if (
      !Array.isArray(items) ||
      items.some(
        (item) =>
          !item ||
          (item.projectId !== undefined &&
            typeof item.projectId !== "string") ||
          !Number.isFinite(item.queuedAt) ||
          (item.checkAt !== undefined && !Number.isFinite(item.checkAt)),
      )
    )
      throw new Error("Choose valid observation timing data");
    await Promise.allSettled(
      this.providers("observations", context).map((provider) =>
        this.call(
          provider,
          "schedule",
          { items: items as readonly AgentSupportSchedule[] },
          context,
        ),
      ),
    );
  }
  async plan(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<AgentSupportWorkspacePlan | undefined> {
    const request = this.request<AgentSupportWorkspaceContext>(input, context);
    for (const provider of this.providers("workspace", context)) {
      const selected = await this.select(provider, context);
      const plan = (await selected.handle.call(
        "plan",
        request,
        this.scope(context),
      )) as AgentSupportWorkspacePlan | undefined;
      if (!plan) continue;
      if (
        typeof plan.id !== "string" ||
        typeof plan.title !== "string" ||
        typeof plan.completedTitle !== "string"
      )
        throw new Error("The provider returned an invalid workspace plan");
      const id = randomUUID();
      for (const [previous, entry] of this.plans)
        if (entry.caller === context.caller && entry.key === key(request)) {
          entry.detach();
          this.plans.delete(previous);
        }
      let entry: WorkspacePlan;
      const owned = this.owned(request, context, () => {
        entry.detach();
        this.plans.delete(id);
      });
      entry = { ...owned, provider: selected, providerId: plan.id, request };
      this.plans.set(id, entry);
      return { id, title: plan.title, completedTitle: plan.completedTitle };
    }
  }
  async *prepare(
    input: unknown,
    context: ServiceCallContext,
  ): AsyncIterable<AgentSupportWorkspaceEvent> {
    const data = object(input);
    const id = text(data.id);
    const request = this.request<AgentSupportWorkspaceContext>(
      data.request,
      context,
    );
    const entry = this.plans.get(id);
    this.assertOwned(entry, context);
    if (
      entry.key !== key(request) ||
      entry.request.workspacePath !== request.workspacePath
    )
      throw new Error("The workspace plan belongs to another run");
    this.plans.delete(id);
    entry.detach();
    let completed = false;
    for await (const event of entry.provider.handle.stream(
      "prepare",
      { id: entry.providerId, request },
      this.scope(context),
    ) as AsyncIterable<AgentSupportWorkspaceEvent>) {
      if (
        completed ||
        !event ||
        (event.type !== "progress" && event.type !== "result")
      )
        throw new Error("The provider returned an invalid workspace update");
      if (event.type === "result") {
        if (
          typeof event.resourceId !== "string" ||
          typeof event.path !== "string"
        )
          throw new Error(
            "The provider returned an invalid workspace resource",
          );
        completed = true;
      } else if (
        typeof event.label !== "string" ||
        (event.detail !== undefined && typeof event.detail !== "string")
      )
        throw new Error(
          "The provider returned an invalid workspace progress update",
        );
      yield event;
    }
    if (!completed)
      throw new Error(
        "Workspace preparation did not finish. Retry the operation.",
      );
  }
  private clearPlans() {
    for (const entry of this.plans.values()) entry.detach();
    this.plans.clear();
  }
}
