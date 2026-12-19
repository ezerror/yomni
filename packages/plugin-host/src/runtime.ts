import { scheduleDeadline } from "./deadline";
import { isHostNamespace } from "./host-namespace";
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { ProviderRegistry } from "./provider-registry";
import { TaskService } from "./tasks/task-service";
import { ResourceLifetime } from "./resource-lifetime";
import { immutableMetadata } from "./immutable-metadata";
import {
  eventIterator,
  managedIterator,
  ServiceError,
} from "./service-channel";
import type {
  PluginManifest,
  PluginModule,
  PluginServiceConnection,
  PluginServiceConnectionState,
  PluginServiceRequirement,
  ToolContext,
} from "@yomni/contracts";
import { TranslationRegistry } from "./translation-registry";
import { lifecycle, cancellable } from "./lifecycle";
import { UiRegistry } from "./ui-registry";
import { CommandRegistry } from "./command-registry";
import {
  backgroundCommandAuthority,
  type CommandAuthority,
} from "./command-dispatcher";
import { backendCommandClient } from "./backend-command-client";
import { PermissionRegistry } from "./permission-registry";
import { platformPermissions } from "./platform-permissions";
import {
  requirePluginDeclarations,
  bindUiRenderers,
  isRendererBinding,
  validateDeclarations,
} from "./declarations";
import { SlotRegistry } from "./slots/slot-registry";
import { SlotInstanceService } from "./slots/slot-instance-service";
import { OpenerRegistry } from "./opener-registry";
import { ServiceRegistry, serviceContractIssue } from "./service-registry";
import { observe, type ActivationStage, type RuntimeObserver } from "./runtime-observer";
import { validateContributionDeclarations } from "./contribution-declarations";
import {
  resolvePluginDependencyPlan,
  type PluginDependencyPlan,
} from "./dependency-plan";

export interface PluginSource {
  readonly trustedBundled?: true;
  /** Validate an installed revision without importing or activating it. */
  verify?(): Promise<void>;
  readonly resourcePath?: string;
  readFrontend?(
    name: string,
    path: string,
  ): Promise<{ body: Uint8Array; mime: string }>;
  readonly manifest: PluginManifest;
  load(): Promise<PluginModule>;
}
interface SelectedService {
  readonly binding: import("@yomni/contracts").ServiceBinding;
  readonly providerSignal: AbortSignal;
  readonly signal: AbortSignal;
  readonly operation: boolean;
}
interface CapturedAuthorization {
  readonly grantedPermissions: readonly import("@yomni/contracts").PluginPermission[];
  readonly requiredPermissions: readonly import("@yomni/contracts").PluginPermission[];
  readonly signal: AbortSignal;
  readonly completionSignal: AbortSignal;
  available(completion?: boolean): boolean;
  refresh(): void;
}
interface BoundServiceProvider {
  readonly entry: PluginRuntimeEntry;
  readonly signal: AbortSignal | undefined;
}
interface AdmissionFacts {
  readonly entry: PluginRuntimeEntry | undefined;
  readonly source: PluginSource | undefined;
  readonly generation: number | undefined;
  readonly state: PluginRuntimeEntry["state"] | undefined;
  readonly activating: boolean | undefined;
  readonly controller: AbortController | undefined;
  readonly controllerAborted: boolean;
  readonly lifetime: ResourceLifetime | undefined;
  readonly quiesced: boolean;
  readonly revoked: boolean;
  readonly permissionProviders: PluginRuntimeEntry["permissionProviders"];
  readonly optionalPermissionProviders: PluginRuntimeEntry["optionalPermissionProviders"];
  readonly requiredProviders: PluginRuntimeEntry["requiredProviders"];
  readonly draining: boolean;
  readonly enabled: boolean;
  readonly extensionsAvailable: boolean;
}
interface AdmissionReads {
  readonly entries: Map<string, AdmissionFacts>;
  readonly permissions: Map<string, string | undefined>;
  readonly available: Set<string>;
  wanted?: ReadonlySet<string>;
  plan?: PluginDependencyPlan;
}
interface AdmissionResult<T> {
  readonly reads: AdmissionReads;
  readonly value: T;
}
export interface PluginRuntimeEntry {
  generation: number;
  activating?: boolean;
  permissionProviders?: Readonly<Record<string, string>>;
  optionalPermissionProviders?: Readonly<Record<string, string>>;
  authorizations?: Set<CapturedAuthorization>;
  requiredProviders?: readonly string[];
  serviceBindings?: Readonly<
    Record<string, import("@yomni/contracts").ServiceBinding>
  >;
  serviceProviders?: ReadonlyMap<string, BoundServiceProvider>;
  selectedServices?: Map<string, Set<SelectedService>>;
  settings?: import("@yomni/contracts").PluginSettingsContribution;
  source: PluginSource;
  module?: PluginModule;
  controller?: AbortController;
  lifetime?: ResourceLifetime;
  /** The static UI registration retains its handles when the backend starts. */
  presentation?: { controller: AbortController; dispose(): void };
  disposers: (() => void)[];
  calls: Set<{
    context?: unknown;
    controller: AbortController;
    completion?: boolean;
  }>;
  state: "inactive" | "active" | "error";
  error?: string;
  cleanupErrors?: readonly string[];
}

/** Host-owned contribution adapters. The substrate does not import their domain implementations. */
export interface PluginRuntimeExtension {
  readonly contributionKeys?: readonly string[];
  add?(entry: PluginRuntimeEntry): void;
  remove?(id: string): void;
  available?(id: string): boolean;
  context?(entry: PluginRuntimeEntry): object;
  declaredContributions?(manifest: PluginManifest): readonly string[];
  contextData?(context: ToolContext): Readonly<Record<string, unknown>>;
  executionSignal?(context: Partial<ToolContext>): AbortSignal;
  activate?(
    entry: PluginRuntimeEntry,
    contributions: import("@yomni/contracts").PluginContributions | void,
  ): void;
  metadata?(entry: PluginRuntimeEntry): Readonly<Record<string, unknown>>;
  backgroundTasks?(): readonly import("@yomni/contracts").BackgroundTask[];
}

const hostContextKeys = new Set([
  "pluginId",
  "lifetime",
  "tasks",
  "resourcePath",
  "services",
  "selectService",
  "catalog",
  "withCallPolicy",
  "serviceEvents",
  "config",
  "storagePath",
  "grantedPermissions",
  "signal",
  "invalidateUi",
]);
const hostContributionKeys = new Set([
  "permissions",
  "capabilities",
  "providers",
  "kinds",
  "slots",
  "slotContributions",
  "renderers",
  "services",
  "settings",
  "openers",
  "translations",
  "ui",
  "commands",
]);
const hostUiContextKeys = new Set([
  "userMessage",
  "toolCallId",
  "projectId",
  "workspacePath",
  "sessionId",
  "runId",
  "signal",
]);

/** No Electron, disk discovery or product state. Owns its mutation ordering. */
export class PluginRuntime {
  private ownedOperation<T>(operation: () => T): T {
    return this.finalizing.exit(() =>
      this.callPolicies.exit(() =>
        this.commands.withoutInvocation(() =>
          this.services.withoutInvocation(operation),
        ),
      ),
    );
  }
  private readonly callPolicies = new AsyncLocalStorage<CommandAuthority>();

  currentServiceCall(owner: string) {
    return this.services.currentInvocation(owner);
  }

  /** Only actual dispatcher state and owner-bound restrictions contribute authority. */
  currentCallPolicy(): CommandAuthority | undefined {
    const current = this.commands.currentContext();
    const command = current ? this.commands.authority(current) : undefined;
    const policy = this.callPolicies.getStore();
    if (!policy) return command;
    const left = command?.permissionBudget;
    const right = policy.permissionBudget;
    const permissionBudget =
      left && right
        ? right.filter((permission) => left.includes(permission))
        : (left ?? right);
    return {
      ...command,
      ...policy,
      ...(permissionBudget ? { permissionBudget } : {}),
      ...(command?.readOnly || policy.readOnly ? { readOnly: true } : {}),
    };
  }

  private withCallPolicy<T>(
    entry: PluginRuntimeEntry,
    activation: AbortController,
    policy: import("@yomni/contracts").PluginCallPolicy,
    operation: () => T,
  ): T {
    const finalizing = this.finalizing.getStore();
    // A service recipient may narrow the caller's real completion lease too.
    const service = this.currentServiceCall(entry.source.manifest.id);
    if (service?.finalization) service.finalization.assertActive();
    else if (
      finalizing?.owner === entry &&
      finalizing.generation === entry.generation
    )
      finalizing.lease.assertActive();
    else {
      activation.signal.throwIfAborted();
      entry.lifetime!.signal.throwIfAborted();
    }
    if (
      this.entries.get(entry.source.manifest.id) !== entry ||
      entry.controller !== activation
    )
      throw new Error("Plugin call policy generation expired");
    const inherited = this.currentCallPolicy();
    const requested = policy.permissionBudget;
    const permissionBudget = requested
      ? [...new Set(requested)].filter(
          (permission) =>
            !inherited?.permissionBudget ||
            inherited.permissionBudget.includes(permission),
        )
      : inherited?.permissionBudget;
    return this.callPolicies.run(
      {
        ...inherited,
        ...(permissionBudget
          ? { permissionBudget: Object.freeze([...permissionBudget]) }
          : {}),
        ...(inherited?.readOnly || policy.readOnly ? { readOnly: true } : {}),
      },
      operation,
    );
  }
  private mutation = Promise.resolve();
  private mutationActive = false;
  private readonly mutationContext = new AsyncLocalStorage<{
    active: boolean;
  }>();
  private readonly finalizing = new AsyncLocalStorage<{
    owner: PluginRuntimeEntry;
    generation: number;
    lease: import("@yomni/contracts").PluginFinalizationLease;
  }>();
  private readonly draining = new Map<PluginRuntimeEntry, Promise<void>>();
  private readonly authorizationCache = new WeakMap<
    PluginRuntimeEntry,
    Map<string, CapturedAuthorization>
  >();
  private readonly handleCache = new WeakMap<
    PluginRuntimeEntry,
    Map<string, import("@yomni/contracts").ServiceHandle>
  >();
  private callerManifest(entry: PluginRuntimeEntry): PluginManifest {
    return entry.source.manifest;
  }
  private readonly availabilityCache = new Map<
    string,
    AdmissionResult<boolean>
  >();
  private readonly permissionCache = new Map<
    string,
    AdmissionResult<boolean>
  >();
  private readonly grantsCache = new Map<
    string,
    AdmissionResult<readonly import("@yomni/contracts").PluginPermission[]>
  >();
  private readonly demandCache = new Map<string, AdmissionResult<boolean>>();
  private readonly catalogEntries = new WeakMap<
    PluginRuntimeEntry,
    {
      row: import("@yomni/contracts").PluginCatalogEntry;
      list: readonly import("@yomni/contracts").PluginCatalogEntry[];
    }
  >();
  private catalogSnapshot: readonly import("@yomni/contracts").PluginCatalogEntry[] =
    Object.freeze([]);
  private catalogRevision = 0;
  private readonly catalogListeners = new Set<(revision: number) => void>();

  private catalogChanged(): void {
    this.availabilityCache.clear();
    this.permissionCache.clear();
    this.grantsCache.clear();
    this.demandCache.clear();
    this.refreshAuthorizations();
    const revision = ++this.catalogRevision;
    for (const emit of this.catalogListeners) emit(revision);
  }

  private admissionFacts(id: string, reads: AdmissionReads): AdmissionFacts {
    const previous = reads.entries.get(id);
    if (previous) return previous;
    const entry = this.entries.get(id);
    const facts: AdmissionFacts = {
      entry,
      source: entry?.source,
      generation: entry?.generation,
      state: entry?.state,
      activating: entry?.activating,
      controller: entry?.controller,
      controllerAborted: entry?.controller?.signal.aborted ?? false,
      lifetime: entry?.lifetime,
      quiesced: entry?.lifetime?.signal.aborted ?? false,
      revoked: entry?.lifetime?.revokedSignal.aborted ?? false,
      permissionProviders: entry?.permissionProviders,
      optionalPermissionProviders: entry?.optionalPermissionProviders,
      requiredProviders: entry?.requiredProviders,
      draining: !!entry && this.draining.has(entry),
      enabled: !!entry && this.enabled(id),
      extensionsAvailable: !this.extensions.some(
        (extension) => extension.available?.(id) === false,
      ),
    };
    reads.entries.set(id, facts);
    return facts;
  }

  private admissionCurrent(reads: AdmissionReads): boolean {
    if (
      reads.wanted &&
      (reads.wanted !== this.wanted || reads.plan !== this.plan)
    )
      return false;
    for (const [id, facts] of reads.entries) {
      const entry = this.entries.get(id);
      if (
        entry !== facts.entry ||
        entry?.source !== facts.source ||
        entry?.generation !== facts.generation ||
        entry?.state !== facts.state ||
        entry?.activating !== facts.activating ||
        entry?.controller !== facts.controller ||
        (entry?.controller?.signal.aborted ?? false) !==
          facts.controllerAborted ||
        entry?.lifetime !== facts.lifetime ||
        (entry?.lifetime?.signal.aborted ?? false) !== facts.quiesced ||
        (entry?.lifetime?.revokedSignal.aborted ?? false) !== facts.revoked ||
        entry?.permissionProviders !== facts.permissionProviders ||
        entry?.optionalPermissionProviders !==
          facts.optionalPermissionProviders ||
        entry?.requiredProviders !== facts.requiredProviders ||
        (!!entry && this.draining.has(entry)) !== facts.draining ||
        (!!entry && this.enabled(id)) !== facts.enabled ||
        !this.extensions.some(
          (extension) => extension.available?.(id) === false,
        ) !== facts.extensionsAvailable
      )
        return false;
    }
    for (const [permission, owner] of reads.permissions)
      if (this.permissions.owner(permission) !== owner) return false;
    return true;
  }

  private admission<T>(
    cache: Map<string, AdmissionResult<T>>,
    key: string,
    evaluate: (reads: AdmissionReads) => T,
  ): T {
    const cached = cache.get(key);
    if (cached && this.admissionCurrent(cached.reads)) return cached.value;
    // Opaque enablement/extension callbacks remain live. Reuse the dependency
    // calculation only while all facts it actually read are unchanged.
    const reads: AdmissionReads = {
      entries: new Map(),
      permissions: new Map(),
      available: new Set(),
    };
    const value = evaluate(reads);
    cache.set(key, { reads, value });
    return value;
  }

  private catalogEntry(entry: PluginRuntimeEntry) {
    const id = entry.source.manifest.id;
    const grantedPermissions = this.grantedPermissions(id);
    const enabled = this.wanted.has(id) && this.enabled(id);
    const available = this.available(id);
    const demandable = this.canDemand(id);
    const previous = this.catalogEntries.get(entry);
    if (
      previous &&
      previous.row.generation === entry.generation &&
      previous.row.state === entry.state &&
      previous.row.enabled === enabled &&
      previous.row.available === available &&
      previous.row.demandable === demandable &&
      previous.row.grantedPermissions.length === grantedPermissions.length &&
      previous.row.grantedPermissions.every(
        (permission, index) => permission === grantedPermissions[index],
      )
    )
      return previous;
    const row = Object.freeze({
      ...(entry.source.trustedBundled ? { trustedBundled: true as const } : {}),
      manifest: this.callerManifest(entry),
      generation: entry.generation,
      enabled,
      available,
      demandable,
      state: entry.state,
      grantedPermissions,
    });
    const current = { row, list: Object.freeze([row]) };
    this.catalogEntries.set(entry, current);
    return current;
  }

  private catalogFor(
    entry: PluginRuntimeEntry,
  ): import("@yomni/contracts").PluginCatalogApi {
    const runtime = this;
    const lifetime = entry.lifetime!;
    const generation = entry.generation;
    const check = () => {
      lifetime.signal.throwIfAborted();
      if (
        this.entries.get(entry.source.manifest.id) !== entry ||
        entry.generation !== generation
      )
        throw new Error("Plugin catalog generation expired");
    };
    return Object.freeze({
      get revision() {
        check();
        return runtime.catalogRevision;
      },
      list: (pluginId?: string) => {
        check();
        if (pluginId !== undefined) {
          const selected = this.entries.get(pluginId);
          return selected
            ? this.catalogEntry(selected).list
            : Object.freeze([]);
        }
        const rows = [...this.entries.values()].map(
          (value) => this.catalogEntry(value).row,
        );
        if (
          rows.length !== this.catalogSnapshot.length ||
          rows.some((row, index) => row !== this.catalogSnapshot[index])
        )
          this.catalogSnapshot = Object.freeze(rows);
        return this.catalogSnapshot;
      },
      changes: (requestSignal?: AbortSignal) => {
        check();
        const signal = AbortSignal.any([
          lifetime.signal,
          ...(requestSignal ? [requestSignal] : []),
        ]);
        const source = eventIterator(
          (emit) => {
            this.catalogListeners.add(emit);
            return () => this.catalogListeners.delete(emit);
          },
          signal,
          (value) => value,
        );
        return managedIterator(
          source,
          { signal, check, close() {} },
          (value) => value,
        ) as AsyncIterableIterator<number>;
      },
    });
  }

  private serviceAvailable(id: string, activating = false): boolean {
    const authority = this.finalizing.getStore();
    if (authority) {
      try {
        authority.lease.assertActive();
      } catch {
        return false;
      }
      if (
        authority.owner.generation !== authority.generation ||
        this.entries.get(authority.owner.source.manifest.id) !== authority.owner
      )
        return false;
      const entry = this.entries.get(id);
      if (
        entry &&
        this.draining.has(entry) &&
        !entry.controller?.signal.aborted
      )
        return true;
    }
    return activating ? this.consumerAvailable(id) : this.available(id);
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    if (this.mutationContext.getStore()?.active)
      return Promise.reject(
        new Error("Plugin lifecycle cannot await a nested mutation"),
      );
    const context = { active: true };
    const result = this.mutation.then(() =>
      this.mutationContext.run(context, async () => {
        this.mutationActive = true;
        try {
          return await operation();
        } finally {
          context.active = false;
          this.mutationActive = false;
          this.catalogChanged();
        }
      }),
    );
    this.mutation = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  private readonly pendingRemoval = new Map<
    string,
    readonly PluginRuntimeExtension[]
  >();
  private extensionContext(
    entry: PluginRuntimeEntry,
  ): Readonly<Record<string, unknown>> {
    const merged: Record<string, unknown> = Object.create(null);
    for (const extension of this.extensions) {
      for (const [key, value] of Object.entries(
        extension.context?.(entry) ?? {},
      )) {
        if (hostContextKeys.has(key) || Object.hasOwn(merged, key))
          throw new Error(`Plugin context capability collision: ${key}`);
        merged[key] = value;
      }
    }
    return merged;
  }
  private uiContextData(context: ToolContext): Partial<ToolContext> {
    const merged: Record<string, unknown> = Object.create(null);
    for (const extension of this.extensions) {
      for (const [key, value] of Object.entries(
        extension.contextData?.(context) ?? {},
      )) {
        if (
          hostUiContextKeys.has(key) ||
          Object.hasOwn(context, key) ||
          Object.hasOwn(merged, key)
        )
          throw new Error(`Plugin UI context capability collision: ${key}`);
        merged[key] = value;
      }
    }
    return merged;
  }
  private bindings: import("@yomni/contracts").ServiceBindings = {};
  private wanted: ReadonlySet<string> = new Set();
  private startup: ReadonlySet<string> | undefined;
  private readonly startupActivations = new WeakMap<
    PluginRuntimeEntry,
    Promise<void>
  >();
  private deferredStartup:
    | {
        pending: Set<string>;
        mounts: Map<string, Promise<void>>;
        completion?: Promise<void>;
      }
    | undefined;
  private plan: PluginDependencyPlan | undefined;
  dependencyPlan(): PluginDependencyPlan {
    return structuredClone(this.plan ?? this.resolvePlan(this.wanted));
  }
  private resolvePlan(wanted: ReadonlySet<string>) {
    return resolvePluginDependencyPlan(
      [...this.entries.values()].map((entry) => entry.source.manifest),
      wanted,
      this.bindings,
    );
  }
  private matchingProviders(
    id: string,
    requirement: PluginServiceRequirement,
    wanted: ReadonlySet<string>,
  ) {
    return [...this.entries].flatMap(([provider, entry]) =>
      // Optional self-consumers can connect after registration; required ones cycle.
      (provider !== id || requirement.optional) && wanted.has(provider)
        ? Object.values(entry.source.manifest.provides ?? {}).flatMap(
            (offer) =>
              !serviceContractIssue(requirement, offer)
                ? [[provider, entry] as const]
                : [],
          )
        : [],
    );
  }
  private resolvedBindings(
    id: string,
    wanted: ReadonlySet<string>,
  ): Record<string, import("@yomni/contracts").ServiceBinding> {
    const plan =
      wanted === this.wanted && this.plan
        ? this.plan
        : this.resolvePlan(wanted);
    return { ...(plan.bindings[id] ?? {}) };
  }
  private serviceDependencies(entry: PluginRuntimeEntry): string[] {
    return [...(entry.requiredProviders ?? [])];
  }
  private permissionHeld(
    id: string,
    permission: string,
    completing = false,
    visited = new Set<string>(),
    reads?: AdmissionReads,
  ): boolean {
    if (!reads)
      return this.admission(
        this.permissionCache,
        JSON.stringify([id, permission, completing]),
        (current) =>
          this.permissionHeld(id, permission, completing, visited, current),
      );
    if (platformPermissions.has(permission)) return true;
    const facts = this.admissionFacts(id, reads);
    const entry = facts.entry;
    if (!entry) return false;
    const optional =
      entry.source.manifest.optionalPermissions?.includes(permission) === true;
    const owner =
      entry.permissionProviders?.[permission] ??
      entry.optionalPermissionProviders?.[permission];
    if (!owner) return false;
    if (
      owner === id &&
      !optional &&
      entry.activating &&
      !entry.controller?.signal.aborted
    )
      return true;
    if (!reads.permissions.has(permission))
      reads.permissions.set(permission, this.permissions.owner(permission));
    if (reads.permissions.get(permission) !== owner) return false;
    const provider = this.admissionFacts(owner, reads).entry;
    if (
      !provider ||
      provider.controller?.signal.aborted ||
      provider.lifetime?.revokedSignal.aborted
    )
      return false;
    if (completing && this.draining.has(provider)) return true;
    if (owner === id)
      return (
        entry.state === "active" &&
        !entry.lifetime?.signal.aborted &&
        facts.enabled
      );
    // An optional grant adds no lifecycle dependency. Its provider may require
    // this consumer, so evaluate the provider's required graph on its own.
    return this.isAvailable(
      owner,
      optional ? new Set() : new Set([...visited, id]),
      false,
      reads,
    );
  }
  holdsPermission(
    id: string,
    permission: import("@yomni/contracts").PluginPermission,
  ): boolean {
    if (!this.entries.get(id)?.source.manifest.permissions.includes(permission))
      return false;
    const finalizing = this.finalizing.getStore();
    let completing = false;
    try {
      finalizing?.lease.assertActive();
      completing = !!finalizing;
    } catch {
      /* expired completion authority */
    }
    return this.permissionHeld(id, permission, completing);
  }
  private grantedPermissions(id: string) {
    const finalizing = this.finalizing.getStore();
    let completing = false;
    try {
      finalizing?.lease.assertActive();
      completing = !!finalizing;
    } catch {
      /* expired completion authority grants nothing extra */
    }
    return this.admission(
      this.grantsCache,
      JSON.stringify([id, completing]),
      (reads) =>
        Object.freeze(
          (
            this.admissionFacts(id, reads).entry?.source.manifest.permissions ??
            []
          ).filter((permission) =>
            this.permissionHeld(id, permission, completing, new Set(), reads),
          ),
        ),
    );
  }
  private refreshAuthorizations(): void {
    for (const entry of this.entries.values()) {
      this.handleCache.delete(entry);
      for (const authorization of entry.authorizations ?? [])
        authorization.refresh();
    }
  }
  private captureAuthorization(
    id: string,
    required?: readonly import("@yomni/contracts").PluginPermission[],
  ): CapturedAuthorization | undefined {
    const entry = this.entries.get(id);
    const activation = entry?.controller;
    const lifetime = entry?.lifetime;
    if (!entry || !activation || !lifetime) return undefined;
    const generation = entry.generation;
    const grantedPermissions = Object.freeze([...this.grantedPermissions(id)]);
    const grants = new Set(grantedPermissions);
    const requiredPermissions = Object.freeze([
      ...new Set(required ?? grantedPermissions),
    ]);
    const providers = new Map(
      grantedPermissions.flatMap((permission) => {
        if (platformPermissions.has(permission)) return [];
        const owner =
          entry.permissionProviders?.[permission] ??
          entry.optionalPermissionProviders?.[permission];
        const provider = owner ? this.entries.get(owner) : undefined;
        return provider?.controller && provider.lifetime
          ? [
              [
                permission,
                {
                  owner: owner!,
                  entry: provider,
                  activation: provider.controller,
                  lifetime: provider.lifetime,
                },
              ] as const,
            ]
          : [];
      }),
    );
    const captures = (entry.authorizations ??= new Set());
    const key = JSON.stringify([...requiredPermissions].sort());
    let cache = this.authorizationCache.get(entry);
    if (!cache) this.authorizationCache.set(entry, (cache = new Map()));
    const current = cache.get(key);
    if (current?.available(true)) {
      const previous = current.grantedPermissions;
      if (
        previous.length === grantedPermissions.length &&
        grantedPermissions.every(
          (permission, index) => previous[index] === permission,
        )
      )
        return current;
    }
    const revoked = new AbortController();
    const withdrawn = new Set<import("@yomni/contracts").PluginPermission>();
    // A channel depends on its declared service permissions, not every optional
    // capability the caller/provider happens to hold for unrelated services.
    const requiredProviders = requiredPermissions.flatMap((permission) => {
      const provider = providers.get(permission);
      return provider ? [provider] : [];
    });
    const completionSignal = AbortSignal.any([
      revoked.signal,
      lifetime.revokedSignal,
      ...requiredProviders.map((provider) => provider.lifetime.revokedSignal),
    ]);
    const signal = AbortSignal.any([
      completionSignal,
      lifetime.signal,
      ...requiredProviders.map((provider) => provider.lifetime.signal),
    ]);
    const grantCurrent = (
      permission: import("@yomni/contracts").PluginPermission,
      completion: boolean,
    ) => {
      if (!grants.has(permission) || withdrawn.has(permission)) return false;
      if (platformPermissions.has(permission)) return true;
      const provider = providers.get(permission);
      return (
        !!provider &&
        this.entries.get(provider.owner) === provider.entry &&
        provider.entry.controller === provider.activation &&
        (entry.permissionProviders?.[permission] ??
          entry.optionalPermissionProviders?.[permission]) === provider.owner &&
        this.permissionHeld(
          id,
          permission,
          completion && this.draining.has(entry),
        )
      );
    };
    const valid = (completion = false) =>
      !completionSignal.aborted &&
      this.entries.get(id) === entry &&
      entry.generation === generation &&
      entry.controller === activation &&
      !activation.signal.aborted &&
      ((completion && this.draining.has(entry)) ||
        this.consumerAvailable(id)) &&
      requiredPermissions.every((permission) =>
        grantCurrent(permission, completion),
      );
    const authorization: CapturedAuthorization = {
      // Mirror only grants still belonging to this snapshot's original epochs.
      // Losing an unrelated grant narrows this mirror without cancelling the
      // channel; restoring the same permission name never revives its old epoch.
      get grantedPermissions() {
        return Object.freeze(
          grantedPermissions.filter((permission) =>
            grantCurrent(permission, true),
          ),
        );
      },
      requiredPermissions,
      signal,
      completionSignal,
      available: (completion = false) =>
        (completion || !signal.aborted) && valid(completion),
      refresh: () => {
        for (const permission of grantedPermissions)
          if (!grantCurrent(permission, true)) withdrawn.add(permission);
        if (!valid(true))
          revoked.abort(new Error("Service authorization was withdrawn"));
        if (completionSignal.aborted) captures.delete(authorization);
      },
    };
    captures.add(authorization);
    cache.set(key, authorization);
    completionSignal.addEventListener(
      "abort",
      () => {
        captures.delete(authorization);
        if (cache.get(key) === authorization) cache.delete(key);
      },
      { once: true },
    );
    return authorization;
  }

  readonly tasks = new TaskService((task) =>
    this.changed({ kind: "content", ...(task ? { owner: task.owner } : {}) }),
  );
  executionSignal(context: Partial<ToolContext>): AbortSignal {
    const signals = this.extensions.flatMap((extension) => {
      const signal = extension.executionSignal?.(context);
      return signal ? [signal] : [];
    });
    return AbortSignal.any(signals);
  }
  private backendTasks(
    entry: PluginRuntimeEntry,
    controller: AbortController,
  ): import("@yomni/contracts/plugin").PluginTasksApi {
    const owner = entry.source.manifest.id;
    const generation = entry.generation;
    const lifetime = entry.lifetime!;
    const runOwned = AsyncResource.bind(<T>(callback: () => T) =>
      callback(),
    ) as <T>(callback: () => T) => T;
    const assertOwner = () => {
      controller.signal.throwIfAborted();
      lifetime.signal.throwIfAborted();
      if (
        this.entries.get(owner) !== entry ||
        entry.generation !== generation ||
        !this.available(owner)
      )
        throw new Error("Task owner is no longer available");
    };
    const handle = <T>(
      id: string,
    ): import("@yomni/contracts/plugin").TaskHandle<T> => {
      const check = () => {
        const completion = this.finalizing.getStore();
        const lease =
          completion?.owner === entry && completion.generation === generation
            ? completion.lease
            : undefined;
        if (lease) lease.assertActive();
        else assertOwner();
        if (
          this.entries.get(owner) !== entry ||
          entry.generation !== generation ||
          (!lease && this.tasks.revoked(id)) ||
          this.tasks.snapshot(id).owner !== owner
        )
          throw new Error("Task is no longer available");
        return lease;
      };
      return {
        id,
        snapshot: async () => {
          check();
          return this.tasks.snapshot(id);
        },
        cancel: async () => {
          check();
          return this.tasks.cancel(id);
        },
        result: async () => {
          const lease = check();
          const result = await cancellable(
            this.tasks.result(id),
            lease?.signal ?? lifetime.signal,
          );
          check();
          return result as T;
        },
        subscribe: (listener, onError) => {
          assertOwner();
          check();
          let closed = false;
          const off = this.tasks.subscribe((snapshot) => {
            if (closed || (snapshot && snapshot.id !== id)) return;
            try {
              check();
              listener(this.tasks.snapshot(id));
            } catch (error) {
              close();
              onError?.(error);
            }
          });
          const close = () => {
            if (closed) return;
            closed = true;
            off();
            lifetime.signal.removeEventListener("abort", close);
          };
          lifetime.signal.addEventListener("abort", close, { once: true });
          listener(this.tasks.snapshot(id));
          return close;
        },
      };
    };
    return {
      start: <T>(
        input: import("@yomni/contracts/plugin").PluginTaskStart<T>,
      ) => {
        assertOwner();
        if (
          !input ||
          typeof input.title !== "string" ||
          !input.title.trim() ||
          typeof input.run !== "function"
        )
          throw new Error("Give the background task a title and operation");
        const parent = this.commands.currentContext();
        const service = this.currentServiceCall(owner);
        const requested = input.context ??
          parent ?? {
            ...(service?.projectId === undefined
              ? {}
              : { projectId: service.projectId }),
            sessionId: service?.sessionId ?? "",
            runId: "",
            signal: controller.signal,
          };
        requested.signal.throwIfAborted();
        service?.signal.throwIfAborted();
        input.signal?.throwIfAborted();
        const matches = (context: Pick<ToolContext,
          "projectId" | "sessionId" | "runId" | "workspacePath" | "toolCallId">) =>
          context.projectId === requested.projectId &&
          context.sessionId === requested.sessionId &&
          context.runId === requested.runId &&
          context.workspacePath === requested.workspacePath &&
          context.toolCallId === requested.toolCallId;
        const admittedParent = parent && matches(parent) ? parent : null;
        if (
          !admittedParent &&
          service &&
          (service.projectId !== requested.projectId ||
            (service.sessionId ?? "") !== requested.sessionId)
        )
          throw new Error("Task scope does not match its invoking service");
        if (parent && !admittedParent && !service)
          throw new Error("Task scope does not match its invoking command");
        const {
          signal: _request,
          reportProgress: _progress,
          ...metadata
        } = requested;
        const data = structuredClone(metadata);
        const scope =
          input.scope ??
          (data.sessionId ? "session" : data.projectId ? "project" : "plugin");
        if (
          !["session", "project", "plugin"].includes(scope) ||
          (scope === "session" && !data.sessionId) ||
          (scope === "project" && !data.projectId)
        )
          throw new Error("Choose an available background task scope");
        const invocationData =
          scope === "plugin" ? { sessionId: "", runId: data.runId } : data;
        const authority = backgroundCommandAuthority(this.currentCallPolicy());
        const tool = this.services.currentToolInvocation(owner);
        const authorizedToolService = this.callPolicies.getStore() && tool && matches(tool);
        const runId = scope === "session" && data.runId && data.toolCallId &&
          !authority?.readOnly && (admittedParent || authorizedToolService)
          ? data.runId : undefined;
        const callerSignals =
          scope === "plugin"
            ? []
            : [
                ...(service?.ownerSignal ? [service.ownerSignal] : []),
                ...(authority?.callers ?? []).flatMap((caller) => {
                  const signal = this.entries.get(caller)?.lifetime?.signal;
                  return signal ? [signal] : [];
                }),
              ];
        const id = this.startTask({
          owner,
          title: input.title,
          scope,
          binding:
            scope === "plugin"
              ? {}
              : {
                  projectId: data.projectId,
                  sessionId: data.sessionId,
                  workspacePath: data.workspacePath,
                  ...(runId ? { runId } : {}),
                },
          signal: AbortSignal.any([
            lifetime.signal,
            ...callerSignals,
            ...(input.signal ? [input.signal] : []),
          ]),
          run: (task) => {
            const invocation = Object.freeze({
              ...invocationData,
              signal: task.signal,
            });
            return runOwned(() =>
              this.callPolicies.run(authority ?? {}, () =>
                this.commands.withBackgroundContext(
                  invocation,
                  () => input.run(Object.freeze({ ...task, invocation })),
                  admittedParent,
                ),
              ),
            );
          },
        });
        return handle<T>(id);
      },
    };
  }
  startTask(options: Parameters<TaskService["start"]>[0]): string {
    const entry = this.entries.get(options.owner);
    if (!entry?.controller || !this.available(options.owner))
      throw new Error("PLUGIN_DISABLED");
    const cancellation = new AbortController();
    const authorization = this.captureAuthorization(options.owner);
    if (!authorization) throw new Error("Task owner authorization unavailable");
    const call = { controller: cancellation };
    entry.calls.add(call);
    try {
      return this.tasks.start({
        ...options,
        signal: AbortSignal.any([
          entry.controller.signal,
          entry.lifetime!.signal,
          authorization.signal,
          options.signal,
          cancellation.signal,
        ]),
        run: (context) => {
          const work = Promise.resolve().then(() => options.run(context));
          entry.lifetime!.retain(work);
          return work;
        },
        settled: () => {
          entry.calls.delete(call);
          options.settled?.();
        },
      });
    } catch (error) {
      entry.calls.delete(call);
      throw error;
    }
  }
  private readonly entries = new Map<string, PluginRuntimeEntry>();
  readonly translations = new TranslationRegistry();
  readonly permissions = new PermissionRegistry();
  readonly ui: UiRegistry;
  readonly commands = new CommandRegistry(
    (id) => this.available(id),
    (id) => this.grantedPermissions(id),
    (id, context) =>
      AbortSignal.any([
        this.lifetime(id).signal,
        this.executionSignal(context),
      ]),
    (owner, id) => {
      const manifest = this.entries.get(owner)?.source.manifest;
      return (
        !!manifest?.declarations &&
        (id.startsWith(owner + ".") ||
          !!manifest.declarations.consumes?.commands?.some((c) => c.id === id))
      );
    },
  );
  readonly providers = new ProviderRegistry(
    this.commands,
    (owner) => this.available(owner),
    (owner, capability, version) =>
      !!this.entries
        .get(owner)
        ?.source.manifest.declarations?.consumes?.capabilities?.some(
          (ref) => ref.id === capability && ref.version === version,
        ),
  );
  readonly slots = new SlotRegistry((owner, _project, presentation) =>
    presentation ? this.presentationAvailable(owner) : this.available(owner),
  );
  readonly slotInstances = new SlotInstanceService(
    this.slots,
    this.commands,
    (owner, context) =>
      AbortSignal.any([
        this.presentationSignal(owner),
        this.executionSignal(context),
      ]),
    () => this.ui,
    (slot) => this.prepareStartupSlot(slot),
    (owner) =>
      this.entries.get(owner)?.presentation && !this.available(owner)
        ? this.demand(owner)
        : undefined,
  );
  readonly openers: OpenerRegistry;
  readonly services: ServiceRegistry;

  /**
   * Activation happens once, before any project is chosen, so handles are built
   * machine-wide and scope is re-checked on every call instead. A declared
   * service the host cannot satisfy is simply absent.
   */
  private serviceHandles(
    id: string,
    entry: PluginRuntimeEntry,
  ): {
    services?: Readonly<
      Record<string, import("@yomni/contracts").ServiceHandle>
    >;
  } {
    const handles: Record<string, import("@yomni/contracts").ServiceHandle> =
      {};
    for (const alias of Object.keys(entry.source.manifest.consumes ?? {})) {
      const handle = this.resolvedServiceHandle(id, entry, alias);
      if (handle) handles[alias] = handle;
    }
    entry.serviceProviders = new Map<string, BoundServiceProvider>(
      Object.keys(entry.source.manifest.consumes ?? {}).flatMap((alias) => {
        const provider = this.entries.get(
          entry.serviceBindings?.[alias]?.provider ?? "",
        );
        // Keep the selected source identity even if an optional provider failed
        // to start, so restoring it replaces the consumer's absent static handle.
        return provider
          ? [
              [
                alias,
                {
                  entry: provider,
                  signal: handles[alias]
                    ? provider.controller?.signal
                    : undefined,
                },
              ],
            ]
          : [];
      }),
    );
    const activation = entry.controller?.signal;
    for (const [alias, requirement] of Object.entries(
      entry.source.manifest.consumes ?? {},
    )) {
      const original = handles[alias];
      if (requirement.bindingMode !== "dynamic" && !original) continue;
      const pinned = entry.serviceProviders.get(alias);
      Object.defineProperty(handles, alias, {
        enumerable: true,
        configurable: true,
        get: () => {
          if (
            !activation ||
            activation.aborted ||
            entry.controller?.signal !== activation ||
            (requirement.bindingMode !== "dynamic" &&
              (!pinned?.signal ||
                pinned.entry !==
                  this.entries.get(
                    entry.serviceBindings?.[alias]?.provider ?? "",
                  ) ||
                pinned.signal !== pinned.entry.controller?.signal))
          )
            return requirement.bindingMode === "dynamic" ? undefined : original;
          return (
            this.resolvedServiceHandle(id, entry, alias) ??
            (requirement.bindingMode === "dynamic" ? undefined : original)
          );
        },
      });
    }
    return Object.keys(handles).length ? { services: handles } : {};
  }
  private resolvedServiceHandle(
    id: string,
    entry: PluginRuntimeEntry,
    alias: string,
    projectId?: string,
  ) {
    const requirement = entry.source.manifest.consumes?.[alias];
    if (!requirement) return undefined;
    const binding = entry.serviceBindings?.[alias];
    const key = JSON.stringify([
      entry.generation,
      alias,
      projectId,
      binding?.provider,
      binding?.service,
      binding ? this.entries.get(binding.provider)?.generation : undefined,
    ]);
    let cache = this.handleCache.get(entry);
    if (!cache) this.handleCache.set(entry, (cache = new Map()));
    const cached = cache.get(key);
    if (cached) return cached;
    const handle = this.services.handles(
      id,
      { [alias]: requirement },
      projectId,
      binding ? { [alias]: binding } : undefined,
      entry.controller?.signal,
      true,
    )[alias];
    if (handle) cache.set(key, handle);
    return handle;
  }
  /** Surface adapter: use the consumer's declared alias and current binding. */
  serviceHandle(id: string, alias: string, projectId?: string) {
    const entry = this.entries.get(id);
    const requirement = entry?.source.manifest.consumes?.[alias];
    if (
      !entry ||
      entry.state !== "active" ||
      !requirement ||
      !this.available(id)
    )
      throw new Error("Service consumer unavailable");
    const handle = this.resolvedServiceHandle(id, entry, alias, projectId);
    if (!handle) throw new Error("Service binding unavailable");
    return handle;
  }
  /** Explicit per-operation selection for an already declared dynamic contract. */
  selectService(
    id: string,
    alias: string,
    binding: import("@yomni/contracts").ServiceBinding,
    scope?: import("@yomni/contracts").ServiceCallScope,
  ): Promise<import("@yomni/contracts").ServiceHandle> {
    const entry = this.entries.get(id);
    if (!entry || !entry.controller)
      return Promise.reject(new Error("Service consumer unavailable"));
    return this.selectServiceFor(
      entry,
      entry.controller,
      alias,
      binding,
      scope,
    );
  }
  private async selectServiceFor(
    consumer: PluginRuntimeEntry,
    controller: AbortController,
    alias: string,
    requested: import("@yomni/contracts").ServiceBinding | undefined,
    scope?: import("@yomni/contracts").ServiceCallScope,
  ): Promise<import("@yomni/contracts").ServiceHandle> {
    const id = consumer.source.manifest.id;
    const selectedScope = { ...scope };
    const check = () => {
      controller.signal.throwIfAborted();
      selectedScope.signal?.throwIfAborted();
      if (
        this.entries.get(id) !== consumer ||
        consumer.controller !== controller ||
        !this.enabled(id) ||
        !this.available(id)
      )
        throw new Error("Service consumer generation unavailable");
    };
    check();
    const requirement = consumer.source.manifest.consumes?.[alias];
    if (
      !requirement ||
      requirement.optional !== true ||
      requirement.autoBind !== true ||
      requirement.bindingMode !== "dynamic"
    )
      throw new Error(
        "Explicit selection requires a declared optional dynamic service alias",
      );
    const configured = () => consumer.serviceBindings?.[alias];
    const targetBinding = requested ?? configured();
    if (!targetBinding) throw new Error("No service binding configured: " + alias);
    const binding = {
      provider: targetBinding.provider,
      service: targetBinding.service,
    };
    const target = this.entries.get(binding.provider);
    const offered = target?.source.manifest.provides?.[binding.service];
    if (!target || !offered)
      throw new Error("Requested service is not declared by its provider");
    const issue = serviceContractIssue(requirement, offered);
    if (issue)
      throw new Error(`Requested service does not satisfy ${alias}: ${issue}`);
    if (!this.wanted.has(binding.provider) || !this.canDemand(binding.provider))
      throw new Error("Requested service provider is not enabled or available");
    // The current activation controller is allocated before its module finishes loading.
    const generation =
      target.generation + (target.controller?.signal.aborted === false ? 0 : 1);
    const admissionSignal = AbortSignal.any([
      controller.signal,
      consumer.lifetime!.signal,
      ...(selectedScope.signal ? [selectedScope.signal] : []),
    ]);
    await cancellable(this.demand(binding.provider), admissionSignal);
    check();
    const currentBinding = configured();
    if (
      !requested &&
      (currentBinding?.provider !== binding.provider ||
        currentBinding.service !== binding.service)
    )
      throw new Error("Service binding changed during selection");
    if (
      this.entries.get(binding.provider) !== target ||
      target.generation !== generation ||
      !this.available(binding.provider)
    )
      throw new Error("Requested service provider changed during selection");
    const handle = this.services.handles(
      id,
      { [alias]: requirement },
      undefined,
      { [alias]: binding },
      controller.signal,
      true,
    )[alias];
    if (!handle) {
      this.services.check(id, alias, requirement, binding);
      throw new Error("Selected service is unavailable");
    }
    const selections = (consumer.selectedServices ??= new Map());
    const selected = selections.get(alias) ?? new Set<SelectedService>();
    selections.set(alias, selected);
    const signal = AbortSignal.any([
      controller.signal,
      ...(selectedScope.signal ? [selectedScope.signal] : []),
    ]);
    if (
      selectedScope.signal ||
      ![...selected].some(
        (value) =>
          !value.operation &&
          value.binding.provider === binding.provider &&
          value.binding.service === binding.service &&
          value.providerSignal === target.controller!.signal,
      )
    ) {
      const selection: SelectedService = {
        binding,
        providerSignal: target.controller!.signal,
        signal,
        operation: !!selectedScope.signal,
      };
      selected.add(selection);
      signal.addEventListener(
        "abort",
        () => {
          selected.delete(selection);
          if (!selected.size) selections.delete(alias);
          if (!selection.operation)
            this.changed({ kind: "connections", owner: id });
        },
        { once: true },
      );
      if (!selection.operation)
        this.changed({ kind: "connections", owner: id });
    }
    const callScope = (next?: import("@yomni/contracts").ServiceCallScope) => ({
      ...selectedScope,
      ...next,
      signal: AbortSignal.any([
        controller.signal,
        ...(selectedScope.signal ? [selectedScope.signal] : []),
        ...(next?.signal ? [next.signal] : []),
      ]),
    });
    return {
      apiVersion: handle.apiVersion,
      call: (method, input, next) =>
        handle.call(method, input, callScope(next)),
      stream: (method, input, next) =>
        handle.stream(method, input, callScope(next)),
      subscribe: (event, next) => handle.subscribe(event, callScope(next)),
    };
  }
  constructor(
    protected readonly extensions: readonly PluginRuntimeExtension[],
    private readonly enabled: (id: string) => boolean,
    private readonly storagePath: (id: string) => Promise<string>,
    private readonly changed: (
      event: import("@yomni/contracts").PluginUiChange,
    ) => void = () => {},
    private readonly config?: (
      id: string,
    ) => import("@yomni/contracts").PluginConfigApi,
    private readonly observer?: RuntimeObserver,
  ) {
    const owned = new Set(hostContributionKeys);
    for (const extension of extensions) {
      for (const key of extension.contributionKeys ?? []) {
        if (owned.has(key))
          throw new Error(`Plugin contribution ownership collision: ${key}`);
        owned.add(key);
      }
    }
    this.ui = new UiRegistry(
      (id, project) => this.available(id),
      (owner, id, input, context, request, authority) =>
        this.commands.executeBound(
          owner,
          id,
          input,
          { ...context, ...this.uiContextData(context) },
          request,
          [id],
          0,
          authority?.permissionBudget
            ? (this.commands.bound(owner, id).requiredPermissions ?? []).filter(
                (permission) =>
                  authority.permissionBudget!.includes(permission),
              )
            : undefined,
          authority,
        ),
      (owner, id) => {
        try {
          return this.commands.bound(owner, id).readOnly === true;
        } catch {
          return false;
        }
      },
      (owner, work) => this.entries.get(owner)?.lifetime?.retain(work),
      this.slots,
    );
    this.openers = new OpenerRegistry((id, project) => this.available(id));
    this.services = new ServiceRegistry(
      (id) => this.serviceAvailable(id),
      (id) => new Set(this.grantedPermissions(id)),
      (provider, projectId, controller, completion) => {
        const entry = this.entries.get(provider);
        if (!entry) return () => {};
        const call = {
          context: projectId === undefined ? {} : { projectId },
          controller,
          ...(completion ? { completion: true } : {}),
        };
        entry.calls.add(call);
        return () => entry.calls.delete(call);
      },
      (id) => this.serviceAvailable(id, true),
      (context) =>
        this.finalizing.getStore()?.lease.signal ??
        this.executionSignal(context ?? {}),
      (consumer, provider) => {
        const owners = [this.entries.get(consumer), this.entries.get(provider)];
        if (
          !owners[0] ||
          !owners[1] ||
          !this.consumerAvailable(consumer) ||
          !this.available(provider)
        )
          return undefined;
        const retained = owners.map((entry) => ({
          entry: entry!,
          generation: entry!.generation,
        }));
        const signal = AbortSignal.any(
          retained.map(({ entry }) => entry.lifetime!.revokedSignal),
        );
        return {
          signal,
          available: () =>
            !signal.aborted &&
            retained.every(
              ({ entry, generation }) =>
                this.entries.get(entry.source.manifest.id) === entry &&
                entry.generation === generation &&
                (this.available(entry.source.manifest.id) ||
                  this.draining.has(entry)),
            ),
        };
      },
      () => this.finalizing.getStore()?.lease,
      (owner, work) => this.entries.get(owner)?.lifetime?.retain(work),
      (consumer, captured, completion) => {
        const entry = this.entries.get(consumer);
        const activation = entry?.controller;
        const lifetime = entry?.lifetime;
        if (!entry || !activation || !lifetime) return undefined;
        const generation = entry.generation;
        const authorization = captured ?? this.captureAuthorization(consumer);
        if (!authorization) return undefined;
        const policy = this.currentCallPolicy();
        const manifest = this.callerManifest(entry);
        return Object.freeze({
          pluginId: consumer,
          get grantedPermissions() {
            return authorization.grantedPermissions;
          },
          manifest,
          signal: completion
            ? authorization.completionSignal
            : authorization.signal,
          ...(policy?.permissionBudget
            ? { permissionBudget: Object.freeze([...policy.permissionBudget]) }
            : {}),
          ...(policy?.readOnly ? { readOnly: true } : {}),
          available: () =>
            this.entries.get(consumer) === entry &&
            entry.generation === generation &&
            entry.controller === activation &&
            !activation.signal.aborted &&
            authorization.available(completion),
        });
      },
      (owner, permissions) => this.captureAuthorization(owner, permissions),
      (owner, permission) => this.holdsPermission(owner, permission),
      observer,
    );
  }

  add(source: PluginSource): void {
    if (this.mutationActive)
      throw new Error(
        "Plugin catalog cannot change during a lifecycle mutation",
      );
    if (isHostNamespace(source.manifest.id))
      throw new Error("Reserved host owner");
    const original = source;
    source = {
      ...source,
      manifest: immutableMetadata(structuredClone(source.manifest)),
      load: () => original.load(),
      ...(original.verify ? { verify: original.verify.bind(original) } : {}),
      ...(original.readFrontend
        ? { readFrontend: original.readFrontend.bind(original) }
        : {}),
    };
    if (this.entries.has(source.manifest.id))
      throw new Error("Duplicate plugin: " + source.manifest.id);
    const entry: PluginRuntimeEntry = {
      generation: 0,
      source,
      disposers: [],
      calls: new Set(),
      state: "inactive",
    };
    this.entries.set(source.manifest.id, entry);
    this.plan = undefined;
    const attempted: PluginRuntimeExtension[] = [];
    try {
      for (const extension of this.extensions) {
        attempted.push(extension);
        extension.add?.(entry);
      }
    } catch (cause) {
      for (const extension of attempted.reverse()) {
        try {
          extension.remove?.(source.manifest.id);
        } catch {
          // Preserve the registration failure while releasing other adapters.
        }
      }
      this.entries.delete(source.manifest.id);
      throw cause;
    }
    this.catalogChanged();
  }
  /** The same declarations as list(), without evaluating management extensions. */
  presentationPlugins(): import("@yomni/contracts/plugin-catalog").PluginPresentationSnapshot["plugins"] {
    return Array.from(this.entries.values(), ({ source: { manifest } }) => ({
      manifest: {
        id: manifest.id,
        name: manifest.name,
        ...(manifest.locales ? { locales: manifest.locales } : {}),
      },
      toolDefinitions: manifest.tools ?? [],
    }));
  }
  list(selection?: import("@yomni/contracts/plugin-catalog").PluginCatalogSelection) {
    // Discard unrelated owners before expanding management metadata.
    const entries = selection && "id" in selection
      ? (this.entries.has(selection.id) ? [this.entries.get(selection.id)!] : [])
      : [...this.entries.values()];
    const selected = selection && "declares" in selection
      ? entries.filter(({ source }) => !!source.manifest[selection.declares])
      : entries;
    return selected.map((entry) => ({
      manifest: entry.source.manifest,
      state: entry.state,
      toolDefinitions: entry.source.manifest.tools ?? [],
      skills: entry.source.manifest.skills ?? [],
      tools: [] as string[],
      ...Object.assign(
        {},
        ...this.extensions.map((extension) => extension.metadata?.(entry)),
      ),
      ...(entry.error ? { error: entry.error } : {}),
    }));
  }
  /** The same binding and admission facts used for injected service handles. */
  serviceConnections(
    id: string,
    projectId?: string,
    granted: (owner: string) => boolean = () => true,
    requestedAlias?: string,
  ): readonly PluginServiceConnection[] {
    const entry = this.entries.get(id);
    if (!entry) return [];
    const desired = this.resolvedBindings(id, this.wanted);
    const enabled = (value: PluginRuntimeEntry) =>
      this.enabled(value.source.manifest.id);
    const failures: Record<string, PluginServiceConnectionState> = {
      CONTRACT_MISMATCH: "contract-mismatch",
      VERSION_MISMATCH: "version-mismatch",
      TRANSPORT_MISMATCH: "transport-mismatch",
      PERMISSION: "permission-denied",
      MISSING_SERVICE: "service-missing",
      MISSING_BINDING: "binding-missing",
    };
    return structuredClone(
      Object.entries(entry.source.manifest.consumes ?? {}).flatMap(
        ([alias, requirement]) => {
          if (requestedAlias !== undefined && alias !== requestedAlias)
            return [];
          const selected = [
            ...(entry.selectedServices?.get(alias) ?? []),
          ].filter((value) => !value.signal.aborted);
          const distinct = new Map<string, SelectedService>();
          for (const value of selected) {
            const key = JSON.stringify(value.binding);
            const current = this.entries.get(value.binding.provider)?.controller
              ?.signal;
            if (!distinct.has(key) || value.providerSignal === current)
              distinct.set(key, value);
          }
          return (distinct.size ? [...distinct.values()] : [undefined]).map(
            (selection) => {
              const binding = selection
                ? selection.binding
                : entry.state === "active"
                  ? entry.serviceBindings?.[alias]
                  : desired[alias];
              const pending = desired[alias];
              const restartRequired =
                !selection &&
                entry.state === "active" &&
                (binding?.provider !== pending?.provider ||
                  binding?.service !== pending?.service);
              const provider = binding && this.entries.get(binding.provider);
              const offer =
                binding &&
                provider?.source.manifest.provides?.[binding.service];
              const state = (): PluginServiceConnectionState => {
                if (!binding) {
                  if (restartRequired) return "restart-required";
                  if (
                    this.matchingProviders(id, requirement, this.wanted)
                      .length > 1 &&
                    requirement.autoBind
                  )
                    return "binding-ambiguous";
                  const compatible = this.matchingProviders(
                    id,
                    requirement,
                    new Set(this.entries.keys()),
                  );
                  if (compatible.length) {
                    if (!requirement.autoBind) return "binding-missing";
                    return compatible.every(([owner]) => !granted(owner))
                      ? "provider-unapproved"
                      : "provider-disabled";
                  }
                  const offers = [...this.entries.values()]
                    .flatMap((value) =>
                      Object.values(value.source.manifest.provides ?? {}),
                    )
                    .filter((value) => value.contract === requirement.contract);
                  if (!offers.length) return "provider-missing";
                  return offers.some(
                    (value) => value.apiVersion === requirement.apiVersion,
                  )
                    ? "transport-mismatch"
                    : "version-mismatch";
                }
                if (!provider) return "provider-missing";
                if (!offer) return "service-missing";
                const issue = serviceContractIssue(requirement, offer);
                if (issue) return failures[issue]!;
                if (!granted(binding.provider)) return "provider-unapproved";
                if (!enabled(provider)) return "provider-disabled";
                if (provider.state === "error") return "provider-error";
                if (
                  provider.state === "inactive" &&
                  requirement.optional &&
                  requirement.autoBind &&
                  requirement.bindingMode === "dynamic" &&
                  this.canDemand(binding.provider)
                )
                  return "provider-deferred";
                if (!this.available(binding.provider))
                  return "provider-unavailable";
                try {
                  this.services.check(id, alias, requirement, binding);
                } catch (error) {
                  return (
                    failures[(error as { code?: string }).code ?? ""] ??
                    "service-missing"
                  );
                }
                if (!granted(id) || !enabled(entry) || entry.state !== "active")
                  return "consumer-inactive";
                if (!this.available(id)) return "consumer-unavailable";
                if (
                  selection &&
                  selection.providerSignal !== provider.controller?.signal
                )
                  return "selection-expired";
                if (
                  requirement.bindingMode !== "dynamic" &&
                  (entry.serviceProviders?.get(alias)?.entry !== provider ||
                    !entry.serviceProviders.get(alias)?.signal ||
                    entry.serviceProviders.get(alias)?.signal !==
                      provider.controller?.signal)
                )
                  return "restart-required";
                return "connected";
              };
              const connectionState = state();
              return {
                alias,
                requirement,
                ...(selection ? { selection: "operation" as const } : {}),
                ...(binding ? { binding } : {}),
                state: connectionState,
                restartRequired:
                  restartRequired || connectionState === "restart-required",
                ...(restartRequired && pending
                  ? { pendingBinding: pending }
                  : {}),
                ...(offer ? { offeredVersion: offer.apiVersion } : {}),
              };
            },
          );
        },
      ),
    );
  }
  available(id: string): boolean {
    return this.admission(this.availabilityCache, `${id}:active`, (reads) =>
      this.isAvailable(id, new Set(), false, reads),
    );
  }
  /** Presentation can read its static resources before the consumer can execute. */
  presentationAvailable(id: string): boolean {
    const entry = this.entries.get(id);
    return entry?.presentation && entry.state === "inactive"
      ? !entry.presentation.controller.signal.aborted && this.canDemand(id)
      : this.available(id);
  }
  presentationSignal(id: string): AbortSignal {
    const presentation = this.entries.get(id)?.presentation;
    if (!presentation) return this.lifetime(id).signal;
    if (!this.presentationAvailable(id)) throw new Error("PLUGIN_DISABLED");
    return presentation.controller.signal;
  }
  /** Metadata admission only: listing a selected capability never executes plugin code. */
  canDemand(id: string): boolean {
    return this.admission(this.demandCache, id, (reads) => {
      const plan = (this.plan ??= this.resolvePlan(this.wanted));
      reads.wanted = this.wanted;
      reads.plan = plan;
      const ready = new Set<string>();
      const visit = (owner: string, seen: Set<string>): boolean => {
        const facts = this.admissionFacts(owner, reads);
        const entry = facts.entry;
        if (
          !entry ||
          !this.wanted.has(owner) ||
          !facts.enabled ||
          entry.state === "error" ||
          facts.draining ||
          plan.blocked.has(owner) ||
          seen.has(owner) ||
          !facts.extensionsAvailable
        )
          return false;
        if (ready.has(owner)) return true;
        seen.add(owner);
        const demandable = plan.edges
          .filter((edge) => edge.consumer === owner)
          .every((edge) => visit(edge.provider, new Set(seen)));
        if (demandable) ready.add(owner);
        return demandable;
      };
      return visit(id, new Set());
    });
  }
  private consumerAvailable(id: string): boolean {
    return this.admission(this.availabilityCache, `${id}:consumer`, (reads) =>
      this.isAvailable(id, new Set(), true, reads),
    );
  }
  private isAvailable(
    id: string,
    visited: Set<string>,
    allowActivating: boolean,
    reads: AdmissionReads,
  ): boolean {
    if (visited.has(id)) return false;
    const key = `${id}:${allowActivating}`;
    if (reads.available.has(key)) return true;
    const facts = this.admissionFacts(id, reads);
    if (!facts.extensionsAvailable) return false;
    const entry = facts.entry;
    if (
      !entry ||
      entry.lifetime?.signal.aborted ||
      (entry.state !== "active" &&
        !(
          allowActivating &&
          entry.activating &&
          !entry.controller?.signal.aborted
        )) ||
      !facts.enabled
    )
      return false;
    visited.add(id);
    const available =
      entry.source.manifest.permissions
        .filter(
          (permission) =>
            !entry.source.manifest.optionalPermissions?.includes(permission),
        )
        .every((permission) =>
          this.permissionHeld(id, permission, false, visited, reads),
        ) &&
      this.serviceDependencies(entry).every((provider) =>
        this.isAvailable(provider, new Set(visited), false, reads),
      ) &&
      (entry.source.manifest.dependencies ?? []).every(
        (dep) =>
          dep.optional ||
          this.isAvailable(dep.id, new Set(visited), false, reads),
      );
    if (available) reads.available.add(key);
    return available;
  }
  lifetime(id: string): ResourceLifetime {
    const entry = this.entries.get(id);
    if (!entry?.lifetime || !this.consumerAvailable(id))
      throw new Error("PLUGIN_DISABLED");
    return entry.lifetime;
  }

  reconcile(
    wanted: ReadonlySet<string>,
    bindings: import("@yomni/contracts").ServiceBindings = this.bindings,
    startup?: ReadonlySet<string>,
    initialSlot?: string,
  ): Promise<void> {
    const desired = new Set(wanted);
    const connections = structuredClone(bindings);
    const roots = startup === undefined ? undefined : new Set(startup);
    return this.mutate(() =>
      this.apply(desired, connections, roots, initialSlot),
    );
  }
  /** Activate an already selected plugin and its required providers on first demand. */
  demand(id: string): Promise<void> {
    // An active provider needs no lifecycle mutation or catalog invalidation.
    if (this.available(id)) return Promise.resolve();
    // A startup dependency can already be loading in another mutation.
    // Join that exact activation without waiting for unrelated startup roots.
    const entry = this.entries.get(id);
    const starting = entry && this.startupActivations.get(entry);
    if (starting && !this.mutationContext.getStore()?.active)
      return starting.then(() => {
        if (this.entries.get(id) !== entry || !this.available(id))
          throw new Error("Plugin unavailable: " + id);
      });
    return this.mutate(async () => {
      if (!this.wanted.has(id) || !this.enabled(id))
        throw new Error("Plugin is not enabled: " + id);
      const permitted = new Set(
        [...this.wanted].filter((owner) => this.enabled(owner)),
      );
      // Reuse the plan below throughout recursive provider activation when the
      // live enablement check retained the whole published composition.
      const selected =
        permitted.size === this.wanted.size ? this.wanted : permitted;
      const plan = this.resolvePlan(selected);
      this.plan = plan;
      const issue = plan.issues.find((item) => item.pluginId === id);
      if (issue) throw new Error(issue.message);
      await this.start(id, selected, new Set());
      if (!this.available(id)) throw new Error("Plugin unavailable: " + id);
      this.ui.reconcile();
    });
  }
  private async apply(
    wanted: ReadonlySet<string>,
    bindings: import("@yomni/contracts").ServiceBindings,
    startup: ReadonlySet<string> | undefined,
    initialSlot?: string,
  ): Promise<void> {
    const previousBindings = this.bindings;
    wanted = new Set([...wanted].filter((id) => this.enabled(id)));
    this.wanted = new Set(wanted);
    wanted = this.wanted;
    this.bindings = structuredClone(bindings);
    this.startup = startup;
    this.deferredStartup = undefined;
    this.plan = this.resolvePlan(wanted);
    for (const issue of this.plan.issues)
      observe(this.observer, {
        kind: "plugin", owner: issue.pluginId, stage: "dependency",
        provider: issue.chain[0]?.provider, error: { code: issue.code },
      });
    const stopping: PluginRuntimeEntry[] = [];
    for (const [id, entry] of this.entries) {
      const discovered = this.resolvedBindings(id, wanted);
      entry.optionalPermissionProviders =
        this.plan.optionalPermissionProviders[id] ?? {};
      const autoBindingChanged = Object.entries(
        entry.source.manifest.consumes ?? {},
      ).some(
        ([alias, requirement]) =>
          requirement.autoBind &&
          (requirement.bindingMode !== "dynamic" ||
            !!previousBindings[id]?.[alias] ||
            !!this.bindings[id]?.[alias]) &&
          (discovered[alias]?.provider !==
            entry.serviceBindings?.[alias]?.provider ||
            discovered[alias]?.service !==
              entry.serviceBindings?.[alias]?.service),
      );
      const staticProviderReplaced =
        entry.state === "active" &&
        [...(entry.serviceProviders ?? [])].some(
          ([alias, pinned]) =>
            entry.source.manifest.consumes?.[alias]?.bindingMode !==
              "dynamic" &&
            pinned.entry !==
              this.entries.get(entry.serviceBindings?.[alias]?.provider ?? ""),
        );
      // Optional automatic discovery is admission metadata, not a dependency.
      // A caller may reacquire its alias after a provider appears/disappears;
      // previously obtained handles still retain their provider-instance lease.
      const refreshed = { ...(entry.serviceBindings ?? {}) };
      for (const [alias, requirement] of Object.entries(
        entry.source.manifest.consumes ?? {},
      )) {
        if (
          !requirement.autoBind ||
          !requirement.optional ||
          requirement.bindingMode !== "dynamic" ||
          previousBindings[id]?.[alias] ||
          this.bindings[id]?.[alias]
        )
          continue;
        if (discovered[alias]) refreshed[alias] = discovered[alias];
        else delete refreshed[alias];
      }
      entry.serviceBindings = refreshed;
      if (
        !wanted.has(id) ||
        this.plan.blocked.has(id) ||
        autoBindingChanged ||
        staticProviderReplaced ||
        this.serviceDependencies(entry).some(
          (provider) => !wanted.has(provider),
        ) ||
        (entry.source.manifest.dependencies ?? []).some(
          (dep) => !dep.optional && !wanted.has(dep.id),
        )
      )
        stopping.push(entry);
    }
    this.refreshAuthorizations();
    await this.stopAll(stopping);
    for (const id of this.plan.blocked) {
      const entry = this.entries.get(id);
      if (entry) {
        entry.state = "error";
        entry.error =
          this.plan.issues.find((issue) => issue.pluginId === id)?.message ??
          "Plugin dependency unavailable";
      }
    }
    const roots = this.plan.order.filter((id) => !startup || startup.has(id));
    const windowOwners =
      initialSlot &&
      roots.filter((id) =>
        this.entries
          .get(id)
          ?.source.manifest.declarations?.provides?.slots?.some(
            (slot) => slot.id === initialSlot,
          ),
      );
    if (initialSlot && windowOwners?.length) {
      const pending = new Set(roots);
      this.deferredStartup = { pending, mounts: new Map() };
      for (const id of windowOwners) await this.startRoot(id, pending);
      for (const id of pending) {
        const entry = this.entries.get(id)!;
        if (entry.source.manifest.declarativeUi && entry.state === "inactive") {
          try {
            await this.registerPresentation(id, entry);
          } catch (cause) {
            observe(this.observer, { kind: "plugin", owner: id, stage: "presentation", error: cause });
            entry.state = "error";
            entry.error = String(cause);
            pending.delete(id);
          }
        }
      }
      const contributors = this.startupSlotContributors(initialSlot, roots);
      for (const id of contributors)
        if (!this.hasStartupPresentation(id, initialSlot))
          await this.startRoot(id, pending);
      // Legacy runtime-only contributions cannot be selected from metadata.
      if (!contributors.length) {
        this.deferredStartup = undefined;
        for (const id of pending) await this.startRoot(id);
      }
    } else {
      for (const id of roots) await this.startRoot(id);
    }
    for (const [id, entry] of this.entries) {
      if (!this.available(id))
        for (const call of entry.calls)
          call.controller.abort(new Error("PLUGIN_DISABLED"));
    }
    this.ui.reconcile();
  }
  private async startRoot(id: string, pending?: Set<string>): Promise<void> {
    if (pending && !pending.has(id)) return;
    try {
      await this.start(id, this.wanted, new Set());
    } catch {
      /* per-plugin status retains the error */
    } finally {
      pending?.delete(id);
    }
  }
  private async registerPresentation(id: string, entry: PluginRuntimeEntry) {
    if (entry.presentation || !this.canDemand(id) || !entry.source.readFrontend)
      return;
    await entry.source.verify?.();
    if (!this.canDemand(id)) return;
    const declarations = requirePluginDeclarations(entry.source.manifest);
    // Publish the lease before the registry synchronously wakes slot subscribers.
    const presentation = { controller: new AbortController(), dispose: () => {} };
    entry.presentation = presentation;
    try {
      presentation.dispose = this.slots.register(
        id,
        declarations.provides?.kinds ?? [],
        declarations.provides?.slots ?? [],
        declarations.consumes?.slots ?? [],
      );
    } catch (cause) {
      this.revokePresentation(entry);
      throw cause;
    }
  }
  private revokePresentation(entry: PluginRuntimeEntry): void {
    const presentation = entry.presentation;
    if (!presentation) return;
    delete entry.presentation;
    presentation.controller.abort(
      new ServiceError("CANCELLED", "PLUGIN_DEACTIVATED"),
    );
    presentation.dispose();
  }
  private hasStartupPresentation(id: string, slot: string): boolean {
    return (
      !!this.entries.get(id)?.presentation && this.slots.hasPresentation(slot)
    );
  }
  private startupSlotContributors(
    slot: string,
    roots: Iterable<string>,
  ): string[] {
    return [...roots].filter((id) =>
      this.entries
        .get(id)
        ?.source.manifest.declarations?.consumes?.slots?.some((item) =>
          this.slots.matchesTarget(slot, item.target),
        ),
    );
  }
  private prepareStartupSlot(slot: string): Promise<void> | undefined {
    const deferred = this.deferredStartup;
    if (!deferred || this.mutationContext.getStore()?.active) return;
    const { mounts, pending } = deferred;
    const preparing = mounts.get(slot);
    if (preparing) return preparing;
    const owners = this.startupSlotContributors(slot, pending).filter(
      (id) => !this.hasStartupPresentation(id, slot),
    );
    if (!owners.length) return;
    const operation = this.mutate(async () => {
      if (this.deferredStartup !== deferred) return;
      for (const id of owners) await this.startRoot(id, pending);
      this.ui.reconcile();
    }).finally(() => mounts.delete(slot));
    mounts.set(slot, operation);
    return operation;
  }
  /** Give foreground service calls and slot mounts a turn between startup batches. */
  finishStartup(
    schedule: (batch: () => Promise<void>) => Promise<void> = (batch) =>
      batch(),
  ): Promise<void> {
    const deferred = this.deferredStartup;
    if (!deferred) return Promise.resolve();
    const { pending } = deferred;
    return (deferred.completion ??= (async () => {
      while (this.deferredStartup === deferred && pending.size) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await schedule(() =>
          this.mutate(async () => {
            if (this.deferredStartup !== deferred) return;
            const started = performance.now();
            for (const id of pending) {
              await this.startRoot(id, pending);
              if (performance.now() - started >= 16) break;
            }
            this.ui.reconcile();
          }),
        );
      }
      if (this.deferredStartup === deferred) this.deferredStartup = undefined;
    })());
  }
  protected withToolContext<T>(_context: ToolContext, operation: () => T): T {
    return operation();
  }
  remove(id: string): Promise<void> {
    return this.mutate(() => this.removeEntry(id));
  }
  private async removeEntry(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (entry) {
      await this.stop(entry);
      const failed: PluginRuntimeExtension[] = [];
      let firstError: unknown;
      for (const extension of this.pendingRemoval.get(id) ?? this.extensions) {
        try {
          extension.remove?.(id);
        } catch (cause) {
          failed.push(extension);
          firstError ??= cause;
        }
      }
      if (failed.length) {
        this.pendingRemoval.set(id, failed);
        entry.state = "error";
        entry.error = String(firstError);
        throw firstError;
      }
      this.pendingRemoval.delete(id);
      this.entries.delete(id);
      this.plan = undefined;
      for (const task of this.tasks.list())
        if (task.owner === id) this.tasks.dismiss(task.id);
    }
  }
  private closePromise: Promise<void> | undefined;
  close(): Promise<void> {
    if (this.mutationContext.getStore()?.active)
      return Promise.reject(
        new Error("Plugin lifecycle cannot await a nested mutation"),
      );
    if (this.closePromise) return this.closePromise;
    const pending = this.mutate(async () => {
      this.deferredStartup = undefined;
      this.wanted = new Set();
      this.plan = this.resolvePlan(this.wanted);
      await this.stopAll([...this.entries.values()]);
      await this.tasks.drain();
    });
    this.closePromise = pending.finally(() => {
      this.closePromise = undefined;
    });
    return this.closePromise;
  }
  async settingsCommand(
    id: string,
    projectId: string | null,
    command: string,
    input: unknown,
    source?: { signal: AbortSignal; locale: string },
  ): Promise<unknown> {
    const entry = this.entries.get(id);
    if (
      !entry?.settings ||
      !this.available(id) ||
      !entry.settings.commands.includes(command)
    )
      throw new Error(
        "Settings command unavailable; enable this plugin in the selected scope",
      );
    const controller = new AbortController();
    const cancelDeadline = scheduleDeadline(entry.settings.timeoutMs, () =>
      controller.abort(new Error("Settings command timed out")),
    );
    const context = {
      ...(projectId ? { projectId } : {}),
      signal: AbortSignal.any([
        controller.signal,
        ...(source ? [source.signal] : []),
        entry.controller!.signal,
        this.lifetime(id).signal,
      ]),
    };
    const call = { context, controller };
    entry.calls.add(call);
    try {
      // Empty identity fields are the existing no-conversation marker. No
      // conversation, run, workspace path or user-selected UI scope is invented.
      const commandContext: ToolContext = {
        ...context,
        sessionId: "",
        runId: "",
      };
      return await this.withToolContext(commandContext, () =>
        this.commands.executeBound(
          id,
          command,
          input,
          commandContext,
          {
            id: `${id}.settings`,
            sessionId: "",
            ...(projectId ? { projectId } : {}),
            locale: source?.locale ?? "en",
          },
          entry.settings!.commands,
          0,
          undefined,
          {
            acceptResult: (result) => {
              context.signal.throwIfAborted();
              if (this.entries.get(id) !== entry || !this.available(id))
                throw new Error("Settings command unavailable");
            },
          },
        ),
      );
    } finally {
      cancelDeadline();
      entry.calls.delete(call);
    }
  }
  private start(
    id: string,
    wanted: ReadonlySet<string>,
    visiting: Set<string>,
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (
      !this.deferredStartup ||
      entry?.state !== "inactive" ||
      this.startupActivations.has(entry)
    )
      return this.startEntry(id, wanted, visiting);
    const starting = this.startEntry(id, wanted, visiting).finally(() => {
      this.startupActivations.delete(entry);
    });
    this.startupActivations.set(entry, starting);
    return starting;
  }
  private async startEntry(
    id: string,
    wanted: ReadonlySet<string>,
    visiting: Set<string>,
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error("Missing dependency: " + id);
    if (!wanted.has(id) || !this.enabled(id))
      throw new Error("Plugin is not enabled: " + id);
    if (this.plan?.blocked.has(id))
      throw new Error(
        this.plan.issues.find((issue) => issue.pluginId === id)?.message ??
          "Plugin dependency unavailable",
      );
    if (visiting.has(id)) throw new Error("Circular dependency: " + id);
    if (entry.state === "active") {
      const desired = this.resolvedBindings(id, wanted);
      const aliases = Object.keys(entry.source.manifest.consumes ?? {}).filter(
        (alias) => entry.source.manifest.consumes![alias]!.contract,
      );
      const changed = aliases.some(
        (alias) =>
          desired[alias]?.provider !==
            entry.serviceBindings?.[alias]?.provider ||
          desired[alias]?.service !== entry.serviceBindings?.[alias]?.service,
      );
      if (changed)
        entry.error =
          "Service bindings changed; restart or disable and enable the consumer to apply";
      else if (entry.error?.startsWith("Service bindings changed;"))
        delete entry.error;
      return;
    }
    entry.serviceBindings = this.resolvedBindings(id, wanted);
    let stage: ActivationStage = "verify";
    try {
      // A failed early resource check must pass on retry before any code runs.
      if (entry.source.manifest.declarativeUi && entry.state === "error")
        await entry.source.verify?.();
      requirePluginDeclarations(entry.source.manifest);
      visiting.add(id);
      const plan = this.plan ?? this.resolvePlan(wanted);
      entry.permissionProviders = plan.permissionProviders[id] ?? {};
      entry.optionalPermissionProviders =
        plan.optionalPermissionProviders[id] ?? {};
      entry.requiredProviders = [
        ...new Set(
          plan.edges
            .filter((edge) => edge.consumer === id)
            .map((edge) => edge.provider),
        ),
      ];
      for (const provider of new Set(
        Object.values(entry.permissionProviders),
      )) {
        if (provider === id) continue;
        if (!wanted.has(provider))
          throw new Error("Enable permission provider first: " + provider);
        await this.start(provider, wanted, new Set(visiting));
        for (const [permission, owner] of Object.entries(
          entry.permissionProviders,
        ))
          if (
            owner === provider &&
            this.permissions.owner(permission) !== owner
          )
            throw new Error("Permission provider unavailable: " + permission);
      }
      // An optional provider can require a plugin already on this activation
      // stack. Its own startup turn can run once that dependency is ready.
      const requiredByVisiting = new Set(visiting);
      for (const ancestor of requiredByVisiting) {
        for (const edge of plan.edges) {
          if (edge.provider === ancestor) requiredByVisiting.add(edge.consumer);
        }
      }
      for (const dep of entry.source.manifest.dependencies ?? []) {
        const target = this.entries.get(dep.id);
        if (dep.optional) {
          if (
            (this.startup === undefined || this.startup.has(dep.id)) &&
            !requiredByVisiting.has(dep.id) &&
            wanted.has(dep.id) &&
            target?.source.manifest.version === dep.version
          ) {
            try {
              await this.start(dep.id, wanted, new Set(visiting));
            } catch {
              /* optional */
            }
          }
          continue;
        }
        if (!wanted.has(dep.id) || !target)
          throw new Error("Enable dependency first: " + dep.id);
        if (dep.version !== target.source.manifest.version)
          throw new Error("Dependency version must match exactly: " + dep.id);
        await this.start(dep.id, wanted, new Set(visiting));
      }
      // An optional service carries no dependency edge, so nothing has forced
      // its provider to start yet. Static handles are injected at activation;
      // dynamic aliases reacquire through their lazy getter. Order the provider first, softly: a provider that
      // cannot start must leave the optional service silently absent instead
      // of failing the consumer.
      for (const [name, requirement] of Object.entries(
        entry.source.manifest.consumes ?? {},
      )) {
        const owner = entry.serviceBindings[name]?.provider;
        if (requirement.activation === "on-demand") continue;
        if (requirement.optional && owner && requiredByVisiting.has(owner)) continue;
        if (
          requirement.optional &&
          this.startup !== undefined &&
          (!owner || !this.startup.has(owner))
        )
          continue;
        if (
          requirement.contract &&
          !requirement.optional &&
          (!owner || !wanted.has(owner))
        )
          throw new Error("Missing or disabled service binding: " + name);
        if (
          !owner ||
          !wanted.has(owner) ||
          owner === id ||
          visiting.has(owner) ||
          !this.entries.has(owner)
        )
          continue;
        try {
          await this.start(owner, wanted, new Set(visiting));
        } catch {
          /* an unsatisfiable optional service stays silent */
        }
      }
      // The resolved plan starts required service providers before consumers;
      // runtime admission additionally verifies the actual published implementation.
      for (const [name, requirement] of Object.entries(
        entry.source.manifest.consumes ?? {},
      )) {
        if (requirement.optional) continue;
        this.services.check(id, name, requirement, entry.serviceBindings[name]);
      }
      const generation = ++entry.generation;
      const controller = new AbortController();
      entry.controller = controller;
      const assertCurrent = () => {
        controller.signal.throwIfAborted();
        if (
          !this.enabled(id) ||
          this.serviceDependencies(entry).some(
            (owner) => !this.available(owner),
          )
        )
          throw new Error(
            "Plugin dependency or authorization was withdrawn: " + id,
          );
        if (entry.generation !== generation || this.entries.get(id) !== entry)
          throw new Error("Plugin activation was superseded");
      };
      assertCurrent();
      stage = "load";
      const module = await lifecycle(
        this.ownedOperation(() => entry.source.load()),
      );
      assertCurrent();
      if (typeof module.activate !== "function")
        throw new Error("Plugin must export activate()");
      entry.module = module;
      const lifetime = new ResourceLifetime(controller.signal, {
        runFinalizer: (lease, callback) =>
          this.ownedOperation(() =>
            this.finalizing.run({ owner: entry, generation, lease }, callback),
          ),
        awaitDisposal: () => this.draining.get(entry) ?? Promise.resolve(),
      });
      entry.lifetime = lifetime;
      entry.activating = true;
      stage = "storage";
      const storagePath = await lifecycle(this.storagePath(id));
      assertCurrent();
      const runtime = this;
      stage = "activate";
      const contributions = await lifecycle(
        this.ownedOperation(() =>
          module.activate({
            pluginId: id,
            catalog: this.catalogFor(entry),
            withCallPolicy: (policy, operation) =>
              this.withCallPolicy(entry, controller, policy, operation),
            providers: {
              isAvailable: (capability, context, version = 1) => {
                if (controller.signal.aborted) return false;
                const bound = this.commands.currentContext() ?? context;
                const request = this.commands.authority(bound)?.request ?? {
                  id: `${id}.providers`,
                  sessionId: bound.sessionId,
                  locale: "en",
                };
                return this.providers.isAvailable(
                  id,
                  capability,
                  version,
                  bound,
                  request,
                  [{ id: capability, version }],
                );
              },
              execute: async <T>(
                capability: string,
                input: unknown,
                context: ToolContext,
                version = 1,
              ) => {
                controller.signal.throwIfAborted();
                const bound = this.commands.currentContext() ?? context;
                const request = this.commands.authority(bound)?.request ?? {
                  id: `${id}.providers`,
                  sessionId: bound.sessionId,
                  locale: "en",
                };
                return (await this.providers.execute(
                  id,
                  capability,
                  version,
                  input,
                  bound,
                  request,
                  [{ id: capability, version }],
                  undefined,
                  AbortSignal.any([
                    controller.signal,
                    this.lifetime(id).signal,
                  ]),
                )) as T;
              },
            },
            lifetime,
            tasks: this.backendTasks(entry, controller),
            command: backendCommandClient({
              owner: id,
              activation: controller.signal,
              registry: this.commands,
              serviceContext: () => this.currentServiceCall(id),
              callPolicy: () => this.currentCallPolicy(),
              resourceSignal: (context) =>
                AbortSignal.any([
                  entry.lifetime!.signal,
                  this.executionSignal(context),
                ]),
            }),
            ...this.extensionContext(entry),
            ...(entry.source.resourcePath
              ? { resourcePath: entry.source.resourcePath }
              : {}),
            ...this.serviceHandles(id, entry),
            selectService: (alias, binding, scope) =>
              this.selectServiceFor(entry, controller, alias, binding, scope),
            serviceEvents: {
              hasSubscribers: (service, event, context) => {
                if (controller.signal.aborted || !this.serviceAvailable(id))
                  return false;
                return this.services.hasSubscribers(
                  id,
                  service,
                  event,
                  context,
                );
              },
            },
            ...(this.config ? { config: this.config(id) } : {}),
            storagePath,
            get grantedPermissions() {
              return new Set(runtime.grantedPermissions(id));
            },
            signal: lifetime.signal,
            invalidateUi: (sessionId) => {
              if (!controller.signal.aborted)
                this.changed({
                  kind: "content",
                  owner: id,
                  ...(sessionId ? { sessionId } : {}),
                });
            },
          }),
        ),
      );
      assertCurrent();
      stage = "register";
      const supported = new Set([
        ...hostContributionKeys,
        ...this.extensions.flatMap(
          (extension) => extension.contributionKeys ?? [],
        ),
      ]);
      for (const key of Object.keys(contributions ?? {}))
        if (!supported.has(key))
          throw new Error(
            "Unsupported contribution; host extension required: " + key,
          );
      validateContributionDeclarations(
        entry.source.manifest,
        contributions,
        new Set(
          this.extensions.flatMap(
            (extension) =>
              extension.declaredContributions?.(entry.source.manifest) ?? [],
          ),
        ),
      );
      validateDeclarations(entry.source.manifest, contributions);
      const uiRenderers = bindUiRenderers(entry.source.manifest, contributions);
      for (const extension of this.extensions)
        extension.activate?.(entry, contributions);
      if (contributions?.settings) {
        if (
          (contributions.settings.timeoutMs !== undefined &&
            (!Number.isSafeInteger(contributions.settings.timeoutMs) ||
              contributions.settings.timeoutMs < 0)) ||
          !entry.source.manifest.settings ||
          Object.keys(contributions.settings).some(
            (key) => key !== "commands" && key !== "timeoutMs",
          ) ||
          !Array.isArray(contributions.settings.commands) ||
          contributions.settings.commands.some(
            (command) =>
              !contributions.commands?.some(
                (item) => item.id === command && typeof item.run === "function",
              ),
          )
        )
          throw new Error("Invalid settings contribution");
        const settings = contributions.settings;
        entry.settings = {
          ...settings,
          commands: Object.freeze([...settings.commands]),
        };
      }
      if (contributions?.openers?.length) {
        if (
          contributions.openers.some(
            (item) =>
              typeof item.id !== "string" ||
              !item.id.startsWith(id + ".") ||
              item.id.length > 80 ||
              typeof item.label !== "string" ||
              !item.label.trim() ||
              item.label.length > 80 ||
              typeof item.available !== "function" ||
              typeof item.open !== "function",
          )
        )
          throw new Error("Invalid opener contributions");
        if (!entry.source.manifest.permissions.includes("yomni.process.spawn"))
          throw new Error("Opener contribution requires yomni.process.spawn");
        entry.disposers.push(this.openers.register(id, contributions.openers));
      }
      if (contributions?.services) {
        const services = Object.entries(contributions.services);
        for (const [name, service] of services) {
          if (
            !service ||
            typeof service !== "object" ||
            !service.methods ||
            typeof service.methods !== "object" ||
            !Number.isSafeInteger(service.apiVersion)
          )
            throw new Error("Invalid service contribution: " + name);
          const advertised = entry.source.manifest.provides?.[name];
          if (service.contract || advertised) {
            if (
              !advertised ||
              service.contract !== advertised.contract ||
              service.apiVersion !== advertised.apiVersion ||
              (service.transport ?? "clone") !==
                (advertised.transport ?? "clone")
            )
              throw new Error(
                "Service contribution differs from manifest: " + name,
              );
          }
          // The provider must already hold what it asks callers to hold.
          for (const implementation of [
            ...Object.values(service.methods),
            ...Object.values(service.events ?? {}),
          ])
            if (
              !(implementation?.requiredPermissions ?? []).every((permission) =>
                entry.source.manifest.permissions.includes(permission),
              )
            )
              throw new Error("Undeclared service permission");
        }
        entry.disposers.push(
          this.services.register(id, contributions.services, controller.signal),
        );
      }
      for (const name of Object.keys(entry.source.manifest.provides ?? {}))
        if (!Object.hasOwn(contributions?.services ?? {}, name))
          throw new Error("Missing advertised service: " + name);
      for (const translation of contributions?.translations ?? [])
        entry.disposers.push(this.translations.register(id, translation));
      if (contributions?.permissions?.length)
        entry.disposers.push(
          this.permissions.define(id, contributions.permissions),
        );
      for (const command of contributions?.commands ?? [])
        if (
          !(command.requiredPermissions ?? []).every((permission) =>
            entry.source.manifest.permissions.includes(permission),
          )
        )
          throw new Error("Undeclared command permission");
      if (contributions?.commands)
        entry.disposers.push(
          this.commands.register(id, contributions.commands, controller.signal),
        );
      if (
        contributions?.capabilities?.length ||
        contributions?.providers?.length
      )
        entry.disposers.push(
          this.providers.register(
            id,
            contributions.capabilities ?? [],
            contributions.providers ?? [],
            controller.signal,
          ),
        );
      if (
        !entry.presentation &&
        (contributions?.kinds?.length ||
          contributions?.slots?.length ||
          contributions?.slotContributions?.length)
      )
        entry.disposers.push(
          this.slots.register(
            id,
            contributions.kinds ?? [],
            contributions.slots ?? [],
            (contributions.slotContributions ?? []).filter(
              (entry) => !isRendererBinding(entry),
            ),
          ),
        );
      const registerRenderer = (
        ui: import("./ui-registry").ExecutableUi,
        target?: { slot: string; version: number },
        content?: Readonly<Record<string, unknown>>,
        commands?: readonly string[],
      ) => {
        if (entry.source.manifest.lightweight && ui.slot !== "yomni.ui.panel")
          throw new Error("Frontend-only panel requires a panel renderer role");
        for (const ref of ui.capabilities ?? []) {
          if (
            !(
              entry.source.manifest.declarations?.consumes?.capabilities ?? []
            ).some(
              (value) => value.id === ref.id && value.version === ref.version,
            ) &&
            !(contributions?.capabilities ?? []).some(
              (value) => value.id === ref.id && value.version === ref.version,
            )
          )
            throw new Error("Undeclared UI capability");
        }

        const callable = ui.commands ?? [];
        if (callable.length) {
          const nativePreparation =
            ui.slot === "yomni.conversation.composer" &&
            !!ui.audioInput?.prepareCommand &&
            callable.every(
              (command) => command === ui.audioInput!.prepareCommand,
            );
          if (
            (!nativePreparation &&
              ((!ui.frontend &&
                !(
                  ui.hostRenderer &&
                  ["yomni.ui.panel", "yomni.ui.workbench"].includes(ui.slot)
                )) ||
                !["yomni.ui.panel", "yomni.ui.workbench"].includes(ui.slot))) ||
            ui.act ||
            ui.actions?.length ||
            new Set(callable).size !== callable.length
          )
            throw new Error(
              "UI commands require an admitted command surface without action handlers",
            );
          for (const name of callable) {
            let command;
            try {
              command = this.commands.bound(id, name);
            } catch (error) {
              if (
                entry.source.manifest.declarations?.consumes?.commands?.some(
                  (consumed) => consumed.id === name && consumed.optional,
                )
              )
                continue;
              throw error;
            }
            if (
              !(command.requiredPermissions ?? []).every((permission) =>
                ui.requiredPermissions.includes(permission),
              )
            )
              throw new Error("Surface lacks command permission");
          }
        }
        if (
          ui.messageRenderer !== undefined &&
          !Object.hasOwn(entry.source.manifest.hostRenderers ?? {}, ui.messageRenderer)
        )
          throw new Error("Message renderer must be a declared host module");
        if (
          ui.hostRenderer &&
          (!Object.hasOwn(
            entry.source.manifest.hostRenderers ?? {},
            ui.hostRenderer,
          ) ||
            !entry.source.readFrontend ||
            ![
              "yomni.ui.panel",
              "yomni.ui.workbench",
              "yomni.tool.result",
              "yomni.tool.approval",
              "yomni.composer.environment",
              "yomni.conversation.before-composer",
              "yomni.conversation.header",
            ].includes(ui.slot))
        )
          throw new Error(
            "Host renderer must be a declared tool or inline conversation module",
          );
        if (
          ui.frontend &&
          (!Object.hasOwn(entry.source.manifest.frontends ?? {}, ui.frontend) ||
            !entry.source.readFrontend)
        )
          throw new Error(
            "UI frontend must be declared and supplied by its plugin",
          );
        if (
          !ui.requiredPermissions.every((permission) =>
            entry.source.manifest.permissions.includes(permission),
          )
        )
          throw new Error("Undeclared UI permission");
        return this.ui.register(
          id,
          {
            ...ui,
            render: (request, context, execution) =>
              ui.render(
                request,
                { ...context, ...this.uiContextData(context) },
                execution,
              ),
            ...(ui.act
              ? {
                  act: (action, context, request) =>
                    ui.act!(
                      action,
                      {
                        ...context,
                        ...this.uiContextData(context),
                      },
                      request,
                    ),
                }
              : {}),
          },
          controller.signal,
          target,
          content,
          commands,
        );
      };
      for (const binding of uiRenderers) {
        entry.disposers.push(
          "target" in binding
            ? this.slots.watchRenderer(binding.target, (role) =>
                registerRenderer(
                  { ...binding.renderer, slot: role },
                  binding.target,
                  binding.content,
                  binding.commands,
                ),
              )
            : registerRenderer(binding.ui),
        );
      }
      entry.state = "active";
      delete entry.activating;
      delete entry.error;
      delete entry.cleanupErrors;
    } catch (cause) {
      observe(this.observer, { kind: "plugin", owner: id, stage, error: cause });
      await this.stop(entry);
      entry.state = "error";
      entry.error = String(cause);
      throw cause;
    }
  }
  private async stop(entry: PluginRuntimeEntry): Promise<void> {
    await this.stopAll([entry]);
  }
  private async stopAll(roots: readonly PluginRuntimeEntry[]): Promise<void> {
    const ordered: PluginRuntimeEntry[] = [];
    const seen = new Set<PluginRuntimeEntry>();
    const visit = (entry: PluginRuntimeEntry) => {
      if (seen.has(entry)) return;
      seen.add(entry);
      const id = entry.source.manifest.id;
      for (const dependent of this.entries.values())
        if (
          (dependent.state === "active" || dependent.activating) &&
          (this.serviceDependencies(dependent).includes(id) ||
            [...(dependent.serviceProviders ?? [])].some(
              ([alias, pinned]) =>
                dependent.source.manifest.consumes?.[alias]?.bindingMode !==
                  "dynamic" &&
                pinned.entry === entry &&
                !!pinned.signal &&
                pinned.signal === entry.controller?.signal,
            ) ||
            dependent.source.manifest.dependencies?.some(
              (dep) => !dep.optional && dep.id === id,
            ))
        )
          visit(dependent);
      ordered.push(entry);
    };
    for (const root of roots) visit(root);
    if (!ordered.length) return;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Publish one graph-wide barrier before any cancellation listener can dispose a projection.
    for (const entry of ordered) this.draining.set(entry, barrier);
    const reason = new ServiceError("CANCELLED", "PLUGIN_DEACTIVATED");
    const failures = new Map<PluginRuntimeEntry, unknown>();
    try {
      for (const entry of ordered) {
        entry.state = "inactive";
        delete entry.activating;
      }
      for (const [id, entry] of this.entries) {
        if (entry.presentation && !this.canDemand(id))
          this.revokePresentation(entry);
      }
      // Retained completion authority belongs only to consumers in this drain.
      // An unrelated active consumer loses an optional grant at quiesce too.
      this.refreshAuthorizations();
      for (const entry of ordered) {
        for (const call of entry.calls)
          if (!call.completion) call.controller.abort(reason);
        for (const task of this.tasks.list())
          if (task.owner === entry.source.manifest.id)
            this.tasks.invalidate(task.id);
        entry.lifetime?.quiesce(reason);
      }
      const drained = await Promise.allSettled(
        ordered.map(async (entry) => {
          await entry.lifetime?.drain();
        }),
      );
      drained.forEach((result, index) => {
        if (result.status === "rejected")
          failures.set(ordered[index]!, result.reason);
      });
    } finally {
      release();
    }
    for (const entry of ordered) {
      try {
        await this.disposeEntry(entry, failures.get(entry));
      } finally {
        this.draining.delete(entry);
      }
    }
  }
  private async disposeEntry(
    entry: PluginRuntimeEntry,
    drainError?: unknown,
  ): Promise<void> {
    const id = entry.source.manifest.id;
    entry.generation++;
    delete entry.settings;
    delete entry.activating;
    entry.state = "inactive";

    const failures: unknown[] = drainError === undefined ? [] : [drainError];
    try {
      if (entry.lifetime)
        await lifecycle(
          entry.lifetime.dispose(
            new ServiceError("CANCELLED", "PLUGIN_DEACTIVATED"),
          ),
        );
    } catch (cause) {
      failures.push(cause);
    }
    delete entry.lifetime;
    for (const dispose of entry.disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch (cause) {
        failures.push(cause);
      }
    }
    const module = entry.module;
    delete entry.module;
    entry.controller?.abort(
      new ServiceError("CANCELLED", "PLUGIN_DEACTIVATED"),
    );
    delete entry.controller;
    try {
      if (module?.deactivate)
        await lifecycle(this.ownedOperation(() => module.deactivate!()));
    } catch (cause) {
      failures.push(cause);
    }
    if (failures.length) {
      entry.state = "error";
      const messages = failures.map(String);
      entry.cleanupErrors = messages;
      entry.error =
        messages.length === 1
          ? messages[0]!
          : String(
              new AggregateError(
                failures,
                "Plugin cleanup failed: " + messages.join("; "),
              ),
            );
    }
  }
}
