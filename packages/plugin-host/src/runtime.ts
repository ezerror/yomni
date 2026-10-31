import { isHostNamespace } from "./host-namespace";
import { ProviderRegistry } from "./provider-registry";
import { TaskService } from "./tasks/task-service";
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

export interface PluginSource {
  readonly resourcePath?: string;
  readFrontend?(
    name: string,
    path: string,
  ): Promise<{ body: Uint8Array; mime: string }>;
  readonly manifest: PluginManifest;
  load(): Promise<PluginModule>;
}
export interface PluginRuntimeEntry {
  activating?: boolean;
  permissionProviders?: Readonly<Record<string, string>>;
  serviceBindings?: Readonly<
    Record<string, import("@anypal/contracts").ServiceBinding>
  >;
  serviceProviders?: ReadonlyMap<string, AbortSignal | undefined>;
  settings?: import("@anypal/contracts").PluginSettingsContribution;
  source: PluginSource;
  module?: PluginModule;
  controller?: AbortController;
  disposers: (() => void)[];
  calls: Set<{
    context: Pick<ToolContext, "projectId"> &
      Partial<Pick<ToolContext, "sessionId" | "runId">>;
    controller: AbortController;
  }>;
  state: "inactive" | "active" | "error";
  error?: string;
}

/** Host-owned contribution adapters. The substrate does not import their domain implementations. */
export interface PluginRuntimeExtension {
  readonly contributionKeys?: readonly string[];
  add?(entry: PluginRuntimeEntry): void;
  remove?(id: string): void;
  available?(id: string): boolean;
  context?(
    entry: PluginRuntimeEntry,
  ): Partial<import("@anypal/contracts").PluginContext>;
  contextData?(projectId?: string): Readonly<Record<string, unknown>>;
  activate?(
    entry: PluginRuntimeEntry,
    contributions: import("@anypal/contracts").PluginContributions | void,
  ): void;
  metadata?(entry: PluginRuntimeEntry): Readonly<Record<string, unknown>>;
  backgroundTasks?(): readonly import("@anypal/contracts").BackgroundTask[];
}

const hostContextKeys = new Set([
  "pluginId",
  "scopeSignal",
  "resourcePath",
  "services",
  "serviceEvents",
  "localData",
  "config",
  "storagePath",
  "webPages",
  "panels",
  "grantedPermissions",
  "signal",
  "invalidateUi",
  "runBackground",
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

/** No Electron, disk discovery or UI state. All mutations are serialized by the host. */
export class PluginRuntime {
  private readonly pendingRemoval = new Map<
    string,
    readonly PluginRuntimeExtension[]
  >();
  private extensionContext(
    entry: PluginRuntimeEntry,
  ): Partial<import("@anypal/contracts").PluginContext> {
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
        extension.contextData?.(context.projectId) ?? {},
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
  private readonly scopeControllers = new Map<
    string,
    Map<string | undefined, AbortController>
  >();
  private bindings: import("@anypal/contracts").ServiceBindings = {};
  private wanted: ReadonlySet<string> = new Set();
  private matchingProviders(
    id: string,
    requirement: PluginServiceRequirement,
    wanted: ReadonlySet<string>,
  ) {
    return [...this.entries].filter(
      ([provider, entry]) =>
        // Optional self-consumers can connect after registration; required ones cycle.
        (provider !== id || requirement.optional) &&
        wanted.has(provider) &&
        Object.values(entry.source.manifest.provides ?? {}).some(
          (offer) => !serviceContractIssue(requirement, offer),
        ),
    );
  }
  private resolvedBindings(
    id: string,
    wanted: ReadonlySet<string>,
  ): Record<string, import("@anypal/contracts").ServiceBinding> {
    const bindings = { ...(this.bindings[id] ?? {}) };
    const requirements = this.entries.get(id)?.source.manifest.consumes ?? {};
    for (const [alias, requirement] of Object.entries(requirements)) {
      if (bindings[alias] || !requirement.autoBind) continue;
      const candidates = this.matchingProviders(id, requirement, wanted);
      if (candidates.length !== 1) continue;
      const [provider, entry] = candidates[0]!;
      const service = Object.entries(entry.source.manifest.provides ?? {}).find(
        ([, offer]) => !serviceContractIssue(requirement, offer),
      )?.[0];
      if (service) bindings[alias] = { provider, service };
    }
    return bindings;
  }
  private serviceDependencies(entry: PluginRuntimeEntry): string[] {
    return [
      ...new Set([
        ...Object.values(entry.permissionProviders ?? {}).filter(
          (owner) => owner !== entry.source.manifest.id,
        ),
        ...Object.entries(entry.source.manifest.consumes ?? {}).flatMap(
          ([alias, requirement]) => {
            if (!requirement.contract || requirement.optional) return [];
            const provider = entry.serviceBindings?.[alias]?.provider;
            return provider ? [provider] : [];
          },
        ),
      ]),
    ];
  }
  private resolvePermissionProviders(
    manifest: PluginManifest,
  ): Record<string, string> {
    const providers: Record<string, string> = {};
    for (const permission of manifest.permissions) {
      if (platformPermissions.has(permission)) continue;
      const owners = [...this.entries.values()].filter((entry) =>
        entry.source.manifest.declarations?.provides?.permissions?.some(
          (definition) => definition.id === permission,
        ),
      );
      if (owners.length !== 1)
        throw new Error(
          `Permission requires one declared provider: ${permission}`,
        );
      providers[permission] = owners[0]!.source.manifest.id;
    }
    return providers;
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
    this.changed(
      task
        ? {
            owner: task.owner,
            ...(task.binding.sessionId
              ? { sessionId: task.binding.sessionId }
              : {}),
          }
        : {},
    ),
  );
  startTask(options: Parameters<TaskService["start"]>[0]): string {
    const entry = this.entries.get(options.owner);
    const context = {
      ...(options.binding.projectId
        ? { projectId: options.binding.projectId }
        : {}),
      ...(options.binding.workspacePath
        ? { workspacePath: options.binding.workspacePath }
        : {}),
      sessionId: options.binding.sessionId ?? "",
      runId: "background",
      signal: options.signal,
    };
    if (
      !entry?.controller ||
      !this.withToolContext(context, () =>
        this.available(options.owner, context.projectId),
      )
    )
      throw new Error("PLUGIN_DISABLED");
    if (entry.calls.size >= 32)
      throw new Error("Background task limit reached");
    const cancellation = new AbortController();
    const call = { context, controller: cancellation };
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
  backgroundTasks(): readonly import("@anypal/contracts").BackgroundTask[] {
    return this.tasks
      .list()
      .filter((t) => ["queued", "running", "cancelling"].includes(t.status))
      .map((t) => ({
        id: t.id,
        owner: t.owner,
        sessionId: t.binding.sessionId ?? "",
        ...(t.binding.projectId ? { projectId: t.binding.projectId } : {}),
        label: t.title,
        startedAt: t.startedAt ?? Date.now(),
        stopping: t.status === "cancelling",
      }))
      .concat(this.extensions.flatMap((e) => e.backgroundTasks?.() ?? []));
  }
  backgroundFailures(): readonly import("@anypal/contracts").BackgroundTaskFailure[] {
    return this.tasks
      .list()
      .filter((t) => t.status === "failed")
      .map((t) => ({
        id: t.id,
        owner: t.owner,
        sessionId: t.binding.sessionId ?? "",
        ...(t.binding.projectId ? { projectId: t.binding.projectId } : {}),
        label: t.title,
        failedAt: t.endedAt!,
      }));
  }
  dismissBackgroundFailure(id: string): void {
    this.tasks.dismiss(id);
  }
  private readonly entries = new Map<string, PluginRuntimeEntry>();
  readonly translations = new TranslationRegistry();
  readonly permissions = new PermissionRegistry();
  readonly ui: UiRegistry;
  readonly composer = new ComposerRegistry((id, projectId) =>
    this.available(id, projectId),
  );
  readonly commands = new CommandRegistry(
    (id, projectId) => this.available(id, projectId),
    (id) => this.grantedPermissions(id),
    (id, projectId) => this.scopeSignal(id, projectId || undefined),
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
    (owner, project) => this.available(owner, project),
    (owner, capability, version) =>
      !!this.entries
        .get(owner)
        ?.source.manifest.declarations?.consumes?.capabilities?.some(
          (ref) => ref.id === capability && ref.version === version,
        ),
  );
  readonly slots = new SlotRegistry((owner, projectId) =>
    this.available(owner, projectId),
  );
  readonly slotInstances = new SlotInstanceService(
    this.slots,
    this.commands,
    (owner, projectId) => this.scopeSignal(owner, projectId || undefined),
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
      !this.available(id, projectId)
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
    private readonly extensions: readonly PluginRuntimeExtension[],
    private readonly enabled: (id: string, projectId?: string) => boolean,
    private readonly storagePath: (id: string) => Promise<string>,
    private readonly changed: (
      event: import("@anypal/contracts").PluginUiChange,
    ) => void = () => {},
    private readonly config?: (
      id: string,
    ) => import("@anypal/contracts").PluginConfigApi,
    private readonly webPages?: (
      id: string,
    ) => import("@anypal/contracts").WebPagesApi,
    private readonly localData?: (
      id: string,
      signal: AbortSignal,
    ) => NonNullable<import("@anypal/contracts").PluginContext["localData"]>,
    private readonly panels?: (
      id: string,
    ) => import("@anypal/contracts").PluginPanelsApi,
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
      (id, project) => this.available(id, project),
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
    this.openers = new OpenerRegistry((id, project) =>
      this.available(id, project),
    );
    this.services = new ServiceRegistry(
      (id, project) => this.available(id, project),
      (id) => new Set(this.grantedPermissions(id)),
      (provider, projectId, controller) => {
        const entry = this.entries.get(provider);
        if (!entry) return () => {};
        const call = {
          context: projectId === undefined ? {} : { projectId },
          controller,
        };
        entry.calls.add(call);
        return () => entry.calls.delete(call);
      },
      (id, projectId) => this.consumerAvailable(id, projectId),
    );
  }

  add(source: PluginSource): void {
    if (isHostNamespace(source.manifest.id))
      throw new Error("Reserved host owner");
    const original = source;
    source = {
      ...source,
      manifest: structuredClone(source.manifest),
      load: () => original.load(),
      ...(original.readFrontend
        ? { readFrontend: original.readFrontend.bind(original) }
        : {}),
    };
    if (this.entries.has(source.manifest.id))
      throw new Error("Duplicate plugin: " + source.manifest.id);
    const entry: PluginRuntimeEntry = {
      source,
      disposers: [],
      calls: new Set(),
      state: "inactive",
    };
    this.entries.set(source.manifest.id, entry);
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
      this.enabled(
        value.source.manifest.id,
        value.source.manifest.activationScope === "global"
          ? undefined
          : projectId,
      );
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
            if (!this.available(binding.provider, projectId))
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
            if (!this.available(id, projectId)) return "consumer-unavailable";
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
  available(
    id: string,
    projectId?: string,
    visited = new Set<string>(),
  ): boolean {
    return this.isAvailable(id, projectId, visited, false);
  }
  private consumerAvailable(id: string, projectId?: string): boolean {
    return this.isAvailable(id, projectId, new Set(), true);
  }
  private isAvailable(
    id: string,
    projectId: string | undefined,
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
      (entry.state !== "active" &&
        !(
          allowActivating &&
          entry.activating &&
          !entry.controller?.signal.aborted
        )) ||
      !this.enabled(
        id,
        entry.source.manifest.activationScope === "global"
          ? undefined
          : projectId,
      )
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
        this.available(provider, projectId, new Set(visited)),
      ) &&
      (entry.source.manifest.dependencies ?? []).every(
        (dep) =>
          dep.optional || this.available(dep.id, projectId, new Set(visited)),
      )
    );
  }
  scopeSignal(id: string, projectId?: string): AbortSignal {
    // Initialization may allocate project-bound resources before activate() returns.
    // Use the same admission rules as service consumers; teardown still revokes
    // these scopes if activation fails or the plugin/project becomes unavailable.
    if (!this.consumerAvailable(id, projectId))
      throw new Error("PLUGIN_DISABLED");
    let scopes = this.scopeControllers.get(id);
    if (!scopes) {
      scopes = new Map();
      this.scopeControllers.set(id, scopes);
    }
    let scope = scopes.get(projectId);
    if (!scope) {
      if (scopes.size >= 128)
        throw new Error("Plugin scope resource limit reached");
      scope = new AbortController();
      scopes.set(projectId, scope);
    }
    return scope.signal;
  }

  async reconcile(
    wanted: ReadonlySet<string>,
    bindings: import("@anypal/contracts").ServiceBindings = this.bindings,
  ): Promise<void> {
    const previousBindings = this.bindings;
    this.wanted = new Set(wanted);
    this.bindings = structuredClone(bindings);
    // Revoke schemas and abort cooperatively before invoking plugin teardown.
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
        autoBindingChanged ||
        this.serviceDependencies(entry).some(
          (provider) => !wanted.has(provider),
        ) ||
        (entry.source.manifest.dependencies ?? []).some(
          (dep) => !dep.optional && !wanted.has(dep.id),
        )
      )
        await this.stop(entry);
    }
    for (const id of [...wanted].sort()) {
      try {
        await this.start(id, wanted, new Set());
      } catch {
        /* per-plugin status retains the error */
      }
    }
    for (const [id, entry] of this.entries) {
      for (const [projectId, controller] of this.scopeControllers.get(id) ??
        []) {
        if (
          !this.withToolContext(
            {
              ...(projectId ? { projectId } : {}),
              sessionId: "",
              runId: "reconcile",
              signal: controller.signal,
            },
            () => this.available(id, projectId),
          )
        ) {
          controller.abort(new Error("PLUGIN_SCOPE_DISABLED"));
          this.scopeControllers.get(id)?.delete(projectId);
        }
      }
      for (const call of entry.calls)
        if (
          !this.withToolContext(
            {
              ...call.context,
              sessionId: call.context.sessionId ?? "",
              runId: call.context.runId ?? "reconcile",
              signal: call.controller.signal,
            },
            () => this.available(id, call.context.projectId),
          )
        )
          call.controller.abort(new Error("PLUGIN_DISABLED"));
    }
    for (const task of this.tasks.list()) {
      if (task.status !== "succeeded") continue;
      const context = {
        ...(task.binding.projectId
          ? { projectId: task.binding.projectId }
          : {}),
        sessionId: task.binding.sessionId ?? "",
        runId: "reconcile",
        signal: new AbortController().signal,
      };
      if (
        !this.withToolContext(context, () =>
          this.available(task.owner, context.projectId),
        )
      )
        this.tasks.invalidate(task.id);
    }
    this.ui.reconcile();
  }
  protected withToolContext<T>(_context: ToolContext, operation: () => T): T {
    return operation();
  }
  async remove(id: string): Promise<void> {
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
      for (const task of this.tasks.list())
        if (task.owner === id) this.tasks.dismiss(task.id);
    }
  }
  async close(): Promise<void> {
    for (const entry of [...this.entries.values()].reverse())
      await this.stop(entry);
    await this.tasks.drain();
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
      !this.available(id, projectId ?? undefined) ||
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
        this.scopeSignal(id, projectId ?? undefined),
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
              if (
                this.entries.get(id) !== entry ||
                !this.available(id, projectId ?? undefined)
              )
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
      entry.permissionProviders = this.resolvePermissionProviders(
        entry.source.manifest,
      );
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
        if (dep.optional && !wanted.has(dep.id)) continue;
        const target = this.entries.get(dep.id);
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
      // A required service is declared together with a non-optional dependency,
      // so the provider is already active and this check is deterministic
      // rather than a race. `optional: true` is what buys the silent path.
      for (const [name, requirement] of Object.entries(
        entry.source.manifest.consumes ?? {},
      )) {
        if (requirement.optional) continue;
        this.services.check(id, name, requirement, entry.serviceBindings[name]);
      }
      const module = await lifecycle(entry.source.load());
      if (typeof module.activate !== "function")
        throw new Error("Plugin must export activate()");
      entry.module = module;
      const controller = new AbortController();
      entry.controller = controller;
      entry.activating = true;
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
                AbortSignal.any([
                  controller.signal,
                  this.scopeSignal(id, bound.projectId ?? ""),
                ]),
              )) as T;
            },
          },
          scopeSignal: (projectId) => this.scopeSignal(id, projectId),
          ...this.extensionContext(entry),
          ...(entry.source.resourcePath
            ? { resourcePath: entry.source.resourcePath }
            : {}),
          ...this.serviceHandles(id, entry),
          serviceEvents: {
            hasSubscribers: (service, event, context) => {
              if (
                controller.signal.aborted ||
                !this.available(id, context.projectId)
              )
                return false;
              return this.services.hasSubscribers(id, service, event, context);
            },
          },
          ...(this.localData &&
          entry.source.manifest.permissions.some((permission) =>
            ["pal.storage.read", "pal.storage.write"].includes(permission),
          )
            ? { localData: this.localData(id, controller.signal) }
            : {}),
          ...(this.config ? { config: this.config(id) } : {}),
          storagePath: await this.storagePath(id),
          ...(this.webPages &&
          entry.source.manifest.permissions.includes("pal.browser.control")
            ? { webPages: this.webPages(id) }
            : {}),
          ...(this.panels ? { panels: this.panels(id) } : {}),
          grantedPermissions: new Set(entry.source.manifest.permissions),
          signal: controller.signal,
          invalidateUi: (sessionId) => {
            if (!controller.signal.aborted)
              this.changed({ owner: id, ...(sessionId ? { sessionId } : {}) });
          },
          runBackground: (context, task) => {
            const current = this.commands.currentContext();
            const parent =
              current &&
              current.projectId === context.projectId &&
              current.sessionId === context.sessionId &&
              current.runId === context.runId &&
              current.workspacePath === context.workspacePath &&
              current.toolCallId === context.toolCallId
                ? current
                : null;
            const callers = parent
              ? (this.commands.authority(parent)?.callers ?? [])
              : [];
            const inherited = [...new Set(callers)].map((owner) =>
              this.scopeSignal(owner, context.projectId),
            );
            this.startTask({
              owner: id,
              title: context.label || entry.source.manifest.name,
              binding: {
                projectId: context.projectId,
                sessionId: context.sessionId,
                workspacePath: context.workspacePath,
              },
              scope: context.sessionId ? "session" : "project",
              signal: AbortSignal.any([controller.signal, ...inherited]),
              run: async ({ signal }) => {
                await this.withToolContext({ ...context, signal }, () =>
                  this.commands.withBackgroundContext(
                    { ...context, signal },
                    () => task(signal),
                    parent,
                  ),
                );
              },
            });
          },
        }),
      );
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
    } catch (cause) {
      await this.stop(entry);
      entry.state = "error";
      entry.error = String(cause);
      throw cause;
    }
  }
  private async stop(
    entry: PluginRuntimeEntry,
    stopping = new Set<string>(),
  ): Promise<void> {
    const id = entry.source.manifest.id;
    if (stopping.has(id)) return;
    stopping.add(id);
    // Required consumers must release handles before a provider instance goes away.
    for (const dependent of this.entries.values())
      if (
        dependent.state === "active" &&
        (this.serviceDependencies(dependent).includes(id) ||
          dependent.source.manifest.dependencies?.some(
            (dep) => !dep.optional && dep.id === id,
          ))
      )
        await this.stop(dependent, stopping);
    delete entry.settings;
    delete entry.activating;
    entry.state = "inactive";
    for (const scope of this.scopeControllers.get(id)?.values() ?? [])
      scope.abort(new Error("PLUGIN_DEACTIVATED"));
    this.scopeControllers.delete(id);
    entry.controller?.abort(new Error("PLUGIN_DEACTIVATED"));
    let cleanupError: unknown;
    for (const dispose of entry.disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch (cause) {
        cleanupError ??= cause;
      }
    }
    const module = entry.module;
    delete entry.module;
    delete entry.controller;
    try {
      if (module?.deactivate) await lifecycle(module.deactivate());
    } catch (cause) {
      cleanupError ??= cause;
    }
    if (cleanupError !== undefined) {
      entry.state = "error";
      entry.error = String(cleanupError);
    }
  }
}
