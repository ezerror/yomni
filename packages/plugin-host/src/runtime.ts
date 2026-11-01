import { isHostNamespace } from "./host-namespace";
import { AsyncLocalStorage } from "node:async_hooks";
import { ProviderRegistry } from "./provider-registry";
import { TaskService } from "./tasks/task-service";
import { ResourceLifetime } from "./resource-lifetime";
import type {
  PluginManifest,
  PluginModule,
  PluginServiceConnection,
  PluginServiceConnectionState,
  PluginServiceRequirement,
  ToolContext,
} from "@anypal/contracts";
import { TranslationRegistry } from "./translation-registry";
import { lifecycle, cancellable } from "./lifecycle";
import { UiRegistry } from "./ui-registry";
import { ComposerRegistry } from "./composer-registry";
import { CommandRegistry } from "./command-registry";
import { PermissionRegistry } from "./permission-registry";
import { platformPermissions } from "./platform-permissions";
import {
  requirePluginDeclarations,
  validateDeclarations,
} from "./declarations";
import { SlotRegistry } from "./slots/slot-registry";
import { SlotInstanceService } from "./slots/slot-instance-service";
import { OpenerRegistry } from "./opener-registry";
import { ServiceRegistry, serviceContractIssue } from "./service-registry";
import { validateContributionDeclarations } from "./contribution-declarations";
import {
  resolvePluginDependencyPlan,
  type PluginDependencyPlan,
} from "./dependency-plan";

export interface PluginSource {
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
export interface PluginRuntimeEntry {
  generation: number;
  activating?: boolean;
  permissionProviders?: Readonly<Record<string, string>>;
  requiredProviders?: readonly string[];
  serviceBindings?: Readonly<
    Record<string, import("@anypal/contracts").ServiceBinding>
  >;
  serviceProviders?: ReadonlyMap<string, AbortSignal | undefined>;
  settings?: import("@anypal/contracts").PluginSettingsContribution;
  source: PluginSource;
  module?: PluginModule;
  controller?: AbortController;
  lifetime?: ResourceLifetime;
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
  contextData?(context: ToolContext): Readonly<Record<string, unknown>>;
  executionSignal?(context: Partial<ToolContext>): AbortSignal;
  activate?(
    entry: PluginRuntimeEntry,
    contributions: import("@anypal/contracts").PluginContributions | void,
  ): void;
  metadata?(entry: PluginRuntimeEntry): Readonly<Record<string, unknown>>;
  backgroundTasks?(): readonly import("@anypal/contracts").BackgroundTask[];
}

const hostContextKeys = new Set([
  "pluginId",
  "lifetime",
  "resourcePath",
  "services",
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
  "services",
  "settings",
  "openers",
  "composer",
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
  private mutation = Promise.resolve();
  private mutationActive = false;
  private readonly mutationContext = new AsyncLocalStorage<{
    active: boolean;
  }>();
  private readonly finalizing = new AsyncLocalStorage<{
    owner: PluginRuntimeEntry;
    generation: number;
    lease: import("@anypal/contracts").PluginFinalizationLease;
  }>();
  private readonly draining = new Map<PluginRuntimeEntry, Promise<void>>();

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
  private bindings: import("@anypal/contracts").ServiceBindings = {};
  private wanted: ReadonlySet<string> = new Set();
  private startup: ReadonlySet<string> | undefined;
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
  ): Record<string, import("@anypal/contracts").ServiceBinding> {
    const plan =
      wanted === this.wanted && this.plan
        ? this.plan
        : this.resolvePlan(wanted);
    return { ...(plan.bindings[id] ?? {}) };
  }
  private serviceDependencies(entry: PluginRuntimeEntry): string[] {
    return [...(entry.requiredProviders ?? [])];
  }
  private grantedPermissions(id: string) {
    const entry = this.entries.get(id);
    return (entry?.source.manifest.permissions ?? []).filter(
      (permission) =>
        platformPermissions.has(permission) ||
        (entry?.permissionProviders?.[permission] !== undefined &&
          this.permissions.owner(permission) ===
            entry.permissionProviders[permission]),
    );
  }
  readonly tasks = new TaskService((task) =>
    this.changed(task ? { owner: task.owner } : {}),
  );
  executionSignal(context: Partial<ToolContext>): AbortSignal {
    const signals = this.extensions.flatMap((extension) => {
      const signal = extension.executionSignal?.(context);
      return signal ? [signal] : [];
    });
    return AbortSignal.any(signals);
  }
  startTask(options: Parameters<TaskService["start"]>[0]): string {
    const entry = this.entries.get(options.owner);
    if (!entry?.controller || !this.available(options.owner))
      throw new Error("PLUGIN_DISABLED");
    if (entry.calls.size >= 32)
      throw new Error("Background task limit reached");
    const cancellation = new AbortController();
    const call = { controller: cancellation };
    entry.calls.add(call);
    try {
      return this.tasks.start({
        ...options,
        signal: AbortSignal.any([
          entry.controller.signal,
          options.signal,
          cancellation.signal,
        ]),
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
  readonly composer = new ComposerRegistry((id, projectId) =>
    this.available(id),
  );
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
  readonly slots = new SlotRegistry((owner) => this.available(owner));
  readonly slotInstances = new SlotInstanceService(
    this.slots,
    this.commands,
    (owner, context) =>
      AbortSignal.any([
        this.lifetime(owner).signal,
        this.executionSignal(context),
      ]),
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
      Record<string, import("@anypal/contracts").ServiceHandle>
    >;
  } {
    const handles = this.services.handles(
      id,
      entry.source.manifest.consumes ?? {},
      undefined,
      entry.serviceBindings,
      entry.controller?.signal,
      true,
    );
    entry.serviceProviders = new Map(
      Object.keys(handles).map((alias) => [
        alias,
        this.entries.get(entry.serviceBindings?.[alias]?.provider ?? "")
          ?.controller?.signal,
      ]),
    );
    const activation = entry.controller?.signal;
    for (const [alias, requirement] of Object.entries(
      entry.source.manifest.consumes ?? {},
    )) {
      if (requirement.bindingMode !== "dynamic") continue;
      Object.defineProperty(handles, alias, {
        enumerable: true,
        configurable: true,
        get: () => {
          if (
            !activation ||
            activation.aborted ||
            entry.controller?.signal !== activation
          )
            return undefined;
          return this.services.handles(
            id,
            { [alias]: requirement },
            undefined,
            entry.serviceBindings,
            activation,
            true,
          )[alias];
        },
      });
    }
    return Object.keys(handles).length ? { services: handles } : {};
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
    const binding = entry.serviceBindings?.[alias];
    const handle = this.services.handles(
      id,
      { [alias]: requirement },
      projectId,
      binding ? { [alias]: binding } : undefined,
      entry.controller?.signal,
      true,
    )[alias];
    if (!handle) throw new Error("Service binding unavailable");
    return handle;
  }
  constructor(
    protected readonly extensions: readonly PluginRuntimeExtension[],
    private readonly enabled: (id: string) => boolean,
    private readonly storagePath: (id: string) => Promise<string>,
    private readonly changed: (
      event: import("@anypal/contracts").PluginUiChange,
    ) => void = () => {},
    private readonly config?: (
      id: string,
    ) => import("@anypal/contracts").PluginConfigApi,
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
      manifest: structuredClone(source.manifest),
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
  }
  list() {
    return [...this.entries.values()].map((entry) => ({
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
      Object.entries(entry.source.manifest.consumes ?? {}).map(
        ([alias, requirement]) => {
          const binding =
            entry.state === "active"
              ? entry.serviceBindings?.[alias]
              : desired[alias];
          const pending = desired[alias];
          const restartRequired =
            entry.state === "active" &&
            (binding?.provider !== pending?.provider ||
              binding?.service !== pending?.service);
          const provider = binding && this.entries.get(binding.provider);
          const offer =
            binding && provider?.source.manifest.provides?.[binding.service];
          const state = (): PluginServiceConnectionState => {
            if (!binding) {
              if (restartRequired) return "restart-required";
              if (
                this.matchingProviders(id, requirement, this.wanted).length >
                  1 &&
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
              requirement.bindingMode !== "dynamic" &&
              (!entry.serviceProviders?.has(alias) ||
                entry.serviceProviders.get(alias) !==
                  provider.controller?.signal)
            )
              return "restart-required";
            return "connected";
          };
          const connectionState = state();
          return {
            alias,
            requirement,
            ...(binding ? { binding } : {}),
            state: connectionState,
            restartRequired:
              restartRequired || connectionState === "restart-required",
            ...(restartRequired && pending ? { pendingBinding: pending } : {}),
            ...(offer ? { offeredVersion: offer.apiVersion } : {}),
          };
        },
      ),
    );
  }
  available(id: string): boolean {
    return this.isAvailable(id, new Set(), false);
  }
  /** Metadata admission only: listing a selected capability never executes plugin code. */
  canDemand(id: string): boolean {
    const plan = (this.plan ??= this.resolvePlan(this.wanted));
    const visit = (owner: string, seen: Set<string>): boolean => {
      const entry = this.entries.get(owner);
      if (
        !entry ||
        !this.wanted.has(owner) ||
        !this.enabled(owner) ||
        entry.state === "error" ||
        this.draining.has(entry) ||
        plan.blocked.has(owner) ||
        seen.has(owner) ||
        this.extensions.some(
          (extension) => extension.available?.(owner) === false,
        )
      )
        return false;
      seen.add(owner);
      return plan.edges
        .filter((edge) => edge.consumer === owner)
        .every((edge) => visit(edge.provider, new Set(seen)));
    };
    return visit(id, new Set());
  }
  private consumerAvailable(id: string): boolean {
    return this.isAvailable(id, new Set(), true);
  }
  private isAvailable(
    id: string,
    visited: Set<string>,
    allowActivating: boolean,
  ): boolean {
    if (
      visited.has(id) ||
      this.extensions.some((extension) => extension.available?.(id) === false)
    )
      return false;
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.lifetime?.signal.aborted ||
      (entry.state !== "active" &&
        !(
          allowActivating &&
          entry.activating &&
          !entry.controller?.signal.aborted
        )) ||
      !this.enabled(id)
    )
      return false;
    visited.add(id);
    return (
      entry.source.manifest.permissions.every(
        (permission) =>
          this.grantedPermissions(id).includes(permission) ||
          (allowActivating &&
            entry.activating &&
            entry.permissionProviders?.[permission] === id),
      ) &&
      this.serviceDependencies(entry).every((provider) =>
        this.isAvailable(provider, new Set(visited), false),
      ) &&
      (entry.source.manifest.dependencies ?? []).every(
        (dep) =>
          dep.optional || this.isAvailable(dep.id, new Set(visited), false),
      )
    );
  }
  lifetime(id: string): ResourceLifetime {
    const entry = this.entries.get(id);
    if (!entry?.lifetime || !this.consumerAvailable(id))
      throw new Error("PLUGIN_DISABLED");
    return entry.lifetime;
  }

  reconcile(
    wanted: ReadonlySet<string>,
    bindings: import("@anypal/contracts").ServiceBindings = this.bindings,
    startup?: ReadonlySet<string>,
  ): Promise<void> {
    const desired = new Set(wanted);
    const connections = structuredClone(bindings);
    const roots = startup === undefined ? undefined : new Set(startup);
    return this.mutate(() => this.apply(desired, connections, roots));
  }
  /** Activate an already selected plugin and its required providers on first demand. */
  demand(id: string): Promise<void> {
    return this.mutate(async () => {
      if (!this.wanted.has(id) || !this.enabled(id))
        throw new Error("Plugin is not enabled: " + id);
      const selected = new Set(
        [...this.wanted].filter((owner) => this.enabled(owner)),
      );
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
    bindings: import("@anypal/contracts").ServiceBindings,
    startup: ReadonlySet<string> | undefined,
  ): Promise<void> {
    const previousBindings = this.bindings;
    wanted = new Set([...wanted].filter((id) => this.enabled(id)));
    this.wanted = new Set(wanted);
    wanted = this.wanted;
    this.bindings = structuredClone(bindings);
    this.startup = startup;
    this.plan = this.resolvePlan(wanted);
    const stopping: PluginRuntimeEntry[] = [];
    for (const [id, entry] of this.entries) {
      const discovered = this.resolvedBindings(id, wanted);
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
        this.serviceDependencies(entry).some(
          (provider) => !wanted.has(provider),
        ) ||
        (entry.source.manifest.dependencies ?? []).some(
          (dep) => !dep.optional && !wanted.has(dep.id),
        )
      )
        stopping.push(entry);
    }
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
    for (const id of this.plan.order) {
      if (startup && !startup.has(id)) continue;
      try {
        await this.start(id, wanted, new Set());
      } catch {
        /* per-plugin status retains the error */
      }
    }
    for (const [id, entry] of this.entries) {
      if (!this.available(id))
        for (const call of entry.calls)
          call.controller.abort(new Error("PLUGIN_DISABLED"));
    }
    this.ui.reconcile();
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
    const encoded = JSON.stringify(input);
    if (encoded === undefined || encoded.length > 4000)
      throw new Error("Settings command input too large");
    if (entry.calls.size >= 32) throw new Error("Plugin task limit reached");
    const controller = new AbortController();
    const context = {
      ...(projectId ? { projectId } : {}),
      signal: AbortSignal.any([
        controller.signal,
        ...(source ? [source.signal] : []),
        entry.controller!.signal,
        this.lifetime(id).signal,
        AbortSignal.timeout(
          Math.max(1000, Math.min(120000, entry.settings.timeoutMs ?? 15000)),
        ),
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
              if (JSON.stringify(result ?? null).length > 100000)
                throw new Error("Settings response too large");
            },
          },
        ),
      );
    } finally {
      entry.calls.delete(call);
    }
  }
  private async start(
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
    try {
      requirePluginDeclarations(entry.source.manifest);
      visiting.add(id);
      const plan = this.plan ?? this.resolvePlan(wanted);
      entry.permissionProviders = plan.permissionProviders[id] ?? {};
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
      for (const dep of entry.source.manifest.dependencies ?? []) {
        const target = this.entries.get(dep.id);
        if (dep.optional) {
          if (
            (this.startup === undefined || this.startup.has(dep.id)) &&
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
        if (requirement.optional && this.startup !== undefined && (!owner || !this.startup.has(owner))) continue;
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
      const module = await lifecycle(entry.source.load());
      assertCurrent();
      if (typeof module.activate !== "function")
        throw new Error("Plugin must export activate()");
      entry.module = module;
      entry.lifetime = new ResourceLifetime(controller.signal, {
        runFinalizer: (lease, callback) =>
          this.finalizing.run({ owner: entry, generation, lease }, callback),
        awaitDisposal: () => this.draining.get(entry) ?? Promise.resolve(),
      });
      entry.activating = true;
      const storagePath = await lifecycle(this.storagePath(id));
      assertCurrent();
      const contributions = await lifecycle(
        module.activate({
          pluginId: id,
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
                AbortSignal.any([controller.signal, this.lifetime(id).signal]),
              )) as T;
            },
          },
          lifetime: entry.lifetime,
          ...this.extensionContext(entry),
          ...(entry.source.resourcePath
            ? { resourcePath: entry.source.resourcePath }
            : {}),
          ...this.serviceHandles(id, entry),
          serviceEvents: {
            hasSubscribers: (service, event, context) => {
              if (controller.signal.aborted || !this.serviceAvailable(id))
                return false;
              return this.services.hasSubscribers(id, service, event, context);
            },
          },
          ...(this.config ? { config: this.config(id) } : {}),
          storagePath,
          grantedPermissions: new Set(entry.source.manifest.permissions),
          signal: entry.lifetime.signal,
          invalidateUi: (sessionId) => {
            if (!controller.signal.aborted)
              this.changed({ owner: id, ...(sessionId ? { sessionId } : {}) });
          },
        }),
      );
      assertCurrent();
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
      validateContributionDeclarations(entry.source.manifest, contributions);
      validateDeclarations(entry.source.manifest, contributions);
      for (const extension of this.extensions)
        extension.activate?.(entry, contributions);
      if (contributions?.settings) {
        if (
          (contributions.settings.timeoutMs !== undefined &&
            !Number.isFinite(contributions.settings.timeoutMs)) ||
          !entry.source.manifest.settings ||
          Object.keys(contributions.settings).some(
            (key) => key !== "commands" && key !== "timeoutMs",
          ) ||
          !Array.isArray(contributions.settings.commands) ||
          contributions.settings.commands.length > 20 ||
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
          contributions.openers.length > 4 ||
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
        if (!entry.source.manifest.permissions.includes("pal.process.spawn"))
          throw new Error("Opener contribution requires pal.process.spawn");
        entry.disposers.push(this.openers.register(id, contributions.openers));
      }
      if (contributions?.services) {
        const services = Object.entries(contributions.services);
        if (services.length > 8) throw new Error("Too many plugin services");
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
      if ((contributions?.ui?.length ?? 0) > 20)
        throw new Error("Too many UI contributions");
      if (contributions?.composer)
        entry.disposers.push(
          this.composer.register(
            id,
            contributions.composer,
            entry.source.manifest.permissions,
            controller.signal,
          ),
        );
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
        contributions?.kinds?.length ||
        contributions?.slots?.length ||
        contributions?.slotContributions?.length
      )
        entry.disposers.push(
          this.slots.register(
            id,
            contributions.kinds ?? [],
            contributions.slots ?? [],
            contributions.slotContributions ?? [],
          ),
        );
      for (const ui of contributions?.ui ?? []) {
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
            ui.slot === "pal.conversation.composer" &&
            !!ui.audioInput?.prepareCommand &&
            callable.every(
              (command) => command === ui.audioInput!.prepareCommand,
            );
          if (
            (!nativePreparation &&
              ((!ui.frontend &&
                !(
                  ui.hostRenderer &&
                  ["pal.ui.panel", "pal.ui.workbench"].includes(ui.slot)
                )) ||
                !["pal.ui.panel", "pal.ui.workbench"].includes(ui.slot))) ||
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
          ui.hostRenderer &&
          (!Object.hasOwn(
            entry.source.manifest.hostRenderers ?? {},
            ui.hostRenderer,
          ) ||
            !entry.source.readFrontend ||
            ![
              "pal.ui.panel",
              "pal.ui.workbench",
              "pal.tool.result",
              "pal.tool.approval",
              "pal.conversation.before-composer",
              "pal.conversation.header",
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
        entry.disposers.push(
          this.ui.register(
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
          ),
        );
      }
      entry.state = "active";
      delete entry.activating;
      delete entry.error;
      delete entry.cleanupErrors;
    } catch (cause) {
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
    const reason = new Error("PLUGIN_DEACTIVATED");
    const failures = new Map<PluginRuntimeEntry, unknown>();
    try {
      for (const entry of ordered) {
        entry.state = "inactive";
        delete entry.activating;
      }
      for (const entry of ordered) {
        for (const call of entry.calls)
          if (!call.completion) call.controller.abort(reason);
        for (const task of this.tasks.list())
          if (task.owner === entry.source.manifest.id)
            this.tasks.invalidate(task.id);
        entry.lifetime?.quiesce(reason);
      }
      const drained = await Promise.allSettled(
        ordered.map((entry) => entry.lifetime?.drain()),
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
          entry.lifetime.dispose(new Error("PLUGIN_DEACTIVATED")),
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
    entry.controller?.abort(new Error("PLUGIN_DEACTIVATED"));
    delete entry.controller;
    try {
      if (module?.deactivate) await lifecycle(module.deactivate());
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
