import { AsyncLocalStorage } from "node:async_hooks";
import { ServiceObserver, type RuntimeObserver } from "./runtime-observer";
import type {
  PluginPermission,
  PluginService,
  PluginServiceRequirement,
  ServiceContract,
  ServiceBinding,
  ServiceCallContext,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts";
import {
  TOOL_AUTHORIZATION_PERMISSION,
  TOOL_PROVIDER_CONTRACT,
  type ToolProviderContext,
} from "@yomni/contracts/tool-provider";
import {
  eventIterator,
  managedIterator,
  raceAbort,
  ServiceError,
} from "./service-channel";
export { ServiceError } from "./service-channel";
import { scheduleDeadline } from "./deadline";

export const SERVICE_CALL_TIMEOUT_MS = 0;
export const SERVICE_CHANNEL_TIMEOUT_MS = 0;
const HOST = "\0host"; // Not a valid manifest ID; never injected into plugin context.
const callDepth = new AsyncLocalStorage<number>();

/** Shared by admission, automatic binding and read-only connection diagnostics. */
export function serviceContractIssue(
  required: ServiceContract,
  offered: ServiceContract,
) {
  if (offered.contract !== required.contract) return "CONTRACT_MISMATCH";
  if (offered.apiVersion !== required.apiVersion) return "VERSION_MISMATCH";
  if ((offered.transport ?? "clone") !== (required.transport ?? "clone"))
    return "TRANSPORT_MISMATCH";
  return undefined;
}

interface Registered {
  owner: string;
  service: PluginService;
  lifetime: AbortController;
  signal: AbortSignal;
}
function toolInvocation(
  service: PluginService, method: string, payload: unknown, context: ServiceCallContext,
): ToolProviderContext | undefined {
  if (service.contract !== TOOL_PROVIDER_CONTRACT.contract || method !== "execute" ||
      !context.callerAuthority?.grantedPermissions.includes(TOOL_AUTHORIZATION_PERMISSION) ||
      !payload || typeof payload !== "object" || !("context" in payload))
    return;
  const data = payload.context as Partial<ToolProviderContext> | undefined;
  if (!data || typeof data.runId !== "string" || !data.runId ||
      typeof data.toolCallId !== "string" || !data.toolCallId ||
      typeof data.sessionId !== "string" || !data.sessionId ||
      data.sessionId !== context.sessionId || data.projectId !== context.projectId ||
      (data.workspacePath !== undefined && typeof data.workspacePath !== "string")) return;
  return {
    sessionId: data.sessionId,
    runId: data.runId,
    toolCallId: data.toolCallId,
    ...(data.projectId ? { projectId: data.projectId } : {}),
    ...(data.workspacePath === undefined ? {} : { workspacePath: data.workspacePath }),
  };
}
export interface CompletionChannel {
  readonly signal: AbortSignal;
  available(): boolean;
}
function copy(
  value: unknown,
  side: string,
  name: string,
  reference: boolean,
): unknown {
  if (reference) return value;
  try {
    return structuredClone(value);
  } catch {
    throw new ServiceError(
      "SERIALIZATION",
      `Service ${side} must be structured-cloneable: ${name}`,
    );
  }
}
function budget(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 0)
    throw new ServiceError(
      "INVALID_TIMEOUT",
      "Service timeout must be a non-negative integer",
    );
  return result;
}

/** Explicitly bound, permission-checked, instance-pinned in-process channels. */
export interface ServiceAuthorization {
  readonly grantedPermissions: readonly PluginPermission[];
  readonly signal: AbortSignal;
  readonly completionSignal: AbortSignal;
  available(completion?: boolean): boolean;
}
export class ServiceRegistry {
  /** Callback-free registration metadata; inspecting never calls or starts a provider. */
  describe(
    projectId?: string,
  ): import("@yomni/contracts/plugin-catalog").PluginDevelopmentCatalog["services"] {
    return [...this.entries].map(([name, { owner, service }]) => ({
      owner,
      name,
      contract: service.contract,
      apiVersion: service.apiVersion,
      transport: service.transport ?? "clone",
      available: this.available(owner, projectId),
      methods: Object.fromEntries(
        Object.entries(service.methods).map(([id, method]) => [
          id,
          {
            requiredPermissions: [...(method.requiredPermissions ?? [])],
            stream: !!method.stream,
            timeoutMs: method.timeoutMs ?? 0,
          },
        ]),
      ),
      events: Object.fromEntries(
        Object.entries(service.events ?? {}).map(([id, event]) => [
          id,
          {
            requiredPermissions: [...(event.requiredPermissions ?? [])],
            completion: !!event.completion,
            timeoutMs: event.timeoutMs ?? 0,
          },
        ]),
      ),
    }));
  }
  /** Owner lifecycle work starts a new call chain, independent of whoever caused a load or stop. */
  withoutInvocation<T>(operation: () => T): T {
    return this.invocations.exit(() => callDepth.run(0, operation));
  }
  private readonly invocations = new AsyncLocalStorage<{
    owner: string;
    context: ServiceCallContext;
    check(): void;
    tool?: ToolProviderContext;
  }>();

  /** Platform adapters may reuse only a currently executing provider's real call scope. */
  currentInvocation(owner: string): ServiceCallContext | undefined {
    const invocation = this.invocations.getStore();
    if (!invocation || invocation.owner !== owner) return undefined;
    invocation.context.signal.throwIfAborted();
    invocation.check();
    return invocation.context;
  }
  currentToolInvocation(owner: string): ToolProviderContext | undefined {
    const invocation = this.invocations.getStore();
    if (!invocation?.tool || invocation.owner !== owner) return;
    invocation.context.signal.throwIfAborted();
    invocation.check();
    return invocation.tool;
  }

  private dispatch<T>(
    owner: string,
    lease: { context: ServiceCallContext; check(): void },
    action: () => T,
    tool?: ToolProviderContext,
  ): T {
    return this.invocations.run(
      { owner, context: lease.context, check: lease.check, ...(tool ? { tool } : {}) },
      () => callDepth.run(lease.context.depth, action),
    );
  }
  private readonly entries = new Map<string, Registered>();
  // Authorization epochs outlive an RPC. Weak keys retain neither owner epoch,
  // and request cancellation is never part of this reusable combination.
  private readonly authorizationSignals = new WeakMap<
    AbortSignal,
    WeakMap<AbortSignal, AbortSignal>
  >();
  private readonly requestSources = new WeakMap<
    AbortSignal,
    { targets: Set<AbortController>; abort(): void }
  >();
  private readonly subscribers = new Set<{
    name: string;
    entry: Registered;
    event: string;
    consumer: string;
    projectId: string | undefined;
    sessionId: string | undefined;
    signal: AbortSignal;
    available(): boolean;
  }>();
  private readonly observer?: ServiceObserver;
  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
    private readonly permissions: (
      owner: string,
    ) => ReadonlySet<PluginPermission> = () => new Set(),
    private readonly track: (
      owner: string,
      projectId: string | undefined,
      controller: AbortController,
      completion?: boolean,
    ) => () => void = () => () => {},
    private readonly consumerAvailable = available,
    private readonly operationSignal?: (
      scope: ServiceCallScope | undefined,
    ) => AbortSignal,
    private readonly retainCompletion?: (
      consumer: string,
      provider: string,
    ) => CompletionChannel | undefined,
    private readonly finalization?: () =>
      | import("@yomni/contracts").PluginFinalizationLease
      | undefined,
    private readonly retainExecution: (
      owner: string,
      work: Promise<unknown>,
    ) => void = () => {},
    private readonly callerAuthority?: (
      consumer: string,
      authorization?: ServiceAuthorization,
      completion?: boolean,
    ) => import("@yomni/contracts").ServiceCallerAuthority | undefined,
    private readonly captureAuthorization?: (
      owner: string,
      permissions: readonly PluginPermission[],
    ) => ServiceAuthorization | undefined,
    private readonly permissionHeld?: (
      owner: string,
      permission: PluginPermission,
    ) => boolean,
    observer?: RuntimeObserver,
  ) {
    if (observer) this.observer = new ServiceObserver(observer);
  }

  register(
    owner: string,
    services: Readonly<Record<string, PluginService>>,
    signal?: AbortSignal,
  ): () => void {
    const registered: [string, Registered][] = [];
    const dispose = () => {
      for (const [name, entry] of registered) {
        entry.lifetime.abort(
          new ServiceError("UNAVAILABLE", `Service unavailable: ${name}`),
        );
        if (this.entries.get(name) === entry) this.entries.delete(name);
      }
    };
    try {
      for (const [name, service] of Object.entries(services)) {
        if (
          !name.startsWith(owner + ".") ||
          name === owner + "." ||
          name.length > 200
        )
          throw new Error(`Service name must start with its owner: ${name}`);
        if (this.entries.has(name))
          throw new Error(`Duplicate service: ${name}`);
        if (!Number.isSafeInteger(service.apiVersion) || service.apiVersion < 1)
          throw new Error(`Invalid service apiVersion: ${name}`);
        if (
          service.transport &&
          !["clone", "reference"].includes(service.transport)
        )
          throw new Error("Invalid service transport");
        if (!service.contract) throw new Error("Service needs a contract");
        const methods = Object.entries(service.methods);
        const events = Object.entries(service.events ?? {});
        if (methods.length + events.length < 1)
          throw new Error(`Invalid service method count: ${name}`);
        for (const [method, implementation] of methods) {
          if (
            !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(method) ||
            typeof implementation?.call !== "function" ||
            (implementation.stream !== undefined &&
              typeof implementation.stream !== "function")
          )
            throw new Error(`Invalid service method: ${name}.${method}`);
          budget(implementation.timeoutMs, SERVICE_CALL_TIMEOUT_MS);
        }
        for (const [event, implementation] of events) {
          if (
            !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(event) ||
            typeof implementation?.subscribe !== "function"
          )
            throw new Error(`Invalid service event: ${name}.${event}`);
          budget(implementation.timeoutMs, SERVICE_CHANNEL_TIMEOUT_MS);
        }
        const lifetime = new AbortController();
        const entry = {
          owner,
          service,
          lifetime,
          signal: AbortSignal.any([
            lifetime.signal,
            ...(signal ? [signal] : []),
          ]),
        };
        this.entries.set(name, entry);
        registered.push([name, entry]);
      }
    } catch (error) {
      dispose();
      throw error;
    }
    return dispose;
  }
  resolve(name: string): PluginService | undefined {
    return this.entries.get(name)?.service;
  }
  hasSubscribers(
    owner: string,
    name: string,
    event: string,
    context: Pick<
      import("@yomni/contracts").ToolContext,
      "projectId" | "sessionId"
    >,
  ): boolean {
    const entry = this.entries.get(name);
    if (!entry || entry.owner !== owner || entry.signal.aborted) return false;
    for (const subscriber of this.subscribers)
      if (
        subscriber.name === name &&
        subscriber.entry === entry &&
        subscriber.event === event &&
        subscriber.projectId === context.projectId &&
        subscriber.sessionId === context.sessionId &&
        !subscriber.signal.aborted &&
        subscriber.available()
      )
        return true;
    return false;
  }
  private holds(
    consumer: string,
    requiredPermissions: readonly PluginPermission[],
  ): boolean {
    if (consumer === HOST) return true;
    if (!requiredPermissions.length) return true;
    if (this.permissionHeld)
      return requiredPermissions.every((permission) =>
        this.permissionHeld!(consumer, permission),
      );
    const held = this.permissions(consumer);
    return requiredPermissions.every((permission) => held.has(permission));
  }

  satisfies(consumer: string, service: PluginService): boolean {
    return [
      ...Object.values(service.methods),
      ...Object.values(service.events ?? {}),
    ].some((operation) =>
      this.holds(consumer, operation.requiredPermissions ?? []),
    );
  }

  /** Diagnostics do not enable a plugin or infer a provider from installed candidates. */
  check(
    consumer: string,
    alias: string,
    requirement: PluginServiceRequirement,
    binding?: ServiceBinding,
  ): string {
    if (!requirement.contract || !binding)
      throw new ServiceError(
        "MISSING_BINDING",
        `Missing service binding: ${consumer}.${alias} (${requirement.contract})`,
      );
    const name = binding.service;
    const entry = this.entries.get(name);
    if (!entry || entry.owner !== binding.provider)
      throw new ServiceError("MISSING_SERVICE", "Missing service: " + name);
    const issue = serviceContractIssue(requirement, entry.service);
    if (issue === "CONTRACT_MISMATCH")
      throw new ServiceError(
        "CONTRACT_MISMATCH",
        "Service contract mismatch: " + alias,
      );
    if (issue === "VERSION_MISMATCH")
      throw new ServiceError(
        "VERSION_MISMATCH",
        `Service ${name} requires apiVersion ${requirement.apiVersion}, provider offers ${entry.service.apiVersion}`,
      );
    if (issue === "TRANSPORT_MISMATCH")
      throw new ServiceError(
        "TRANSPORT_MISMATCH",
        "Service transport mismatch: " + alias,
      );
    if (!this.satisfies(consumer, entry.service))
      throw new ServiceError(
        "PERMISSION",
        "Undeclared service permission: " + alias,
      );
    if (
      ![
        ...Object.values(entry.service.methods),
        ...Object.values(entry.service.events ?? {}),
      ].some(
        (operation) =>
          this.holds(consumer, operation.requiredPermissions ?? []) &&
          this.holds(entry.owner, operation.requiredPermissions ?? []),
      )
    )
      throw new ServiceError(
        "PERMISSION",
        "Service provider no longer holds its declared operation permission: " +
          name,
      );
    return name;
  }

  handles(
    consumer: string,
    declared: Readonly<Record<string, PluginServiceRequirement>>,
    projectId?: string,
    bindings: Readonly<Record<string, ServiceBinding>> = {},
    consumerSignal?: AbortSignal,
    scopeIndependent = false,
  ): Record<string, ServiceHandle> {
    const handles: Record<string, ServiceHandle> = Object.create(null);
    for (const [alias, requirement] of Object.entries(declared)) {
      let name: string;
      try {
        name = this.check(consumer, alias, requirement, bindings[alias]);
      } catch {
        continue;
      }
      const entry = this.entries.get(name)!;
      // Pin each operation's grants when the handle is acquired. An unrelated
      // write permission must not revoke a read channel, while a stale write
      // channel must never acquire a newly restored permission epoch.
      const capture = (permissions: readonly PluginPermission[] = []) => ({
        authorization:
          consumer === HOST
            ? undefined
            : this.captureAuthorization?.(consumer, permissions),
        providerAuthorization: this.captureAuthorization?.(
          entry.owner,
          permissions,
        ),
      });
      const methods = new Map(
        Object.entries(entry.service.methods).map(([method, operation]) => [
          method,
          capture(operation.requiredPermissions),
        ]),
      );
      const events = new Map(
        Object.entries(entry.service.events ?? {}).map(([event, operation]) => [
          event,
          capture(operation.requiredPermissions),
        ]),
      );
      if (
        (!scopeIndependent && !this.available(entry.owner, projectId)) ||
        entry.signal.aborted
      )
        continue;
      const handle: ServiceHandle = {
        apiVersion: entry.service.apiVersion,
        call: (method, input, scope) =>
          this.invoke(
            consumer,
            name,
            entry,
            method,
            input,
            scope,
            consumerSignal,
            methods.get(method)?.authorization,
            methods.get(method)?.providerAuthorization,
          ),
        stream: (method, input, scope) =>
          this.stream(
            consumer,
            name,
            entry,
            method,
            input,
            scope,
            consumerSignal,
            methods.get(method)?.authorization,
            methods.get(method)?.providerAuthorization,
          ),
        subscribe: (event, scope) =>
          this.subscribe(
            consumer,
            name,
            entry,
            event,
            scope,
            consumerSignal,
            events.get(event)?.authorization,
            events.get(event)?.providerAuthorization,
          ),
      };
      handles[alias] = this.observer?.wrap(
        handle, consumer === HOST ? "desktop" : consumer, entry.owner, entry.service.contract,
        new Set(methods.keys()), new Set(events.keys()),
      ) ?? handle;
    }
    return handles;
  }

  /** Host adapter only. Pin the provider instance with the same validation and revocation as plugin channels. */
  hostHandle(
    binding: ServiceBinding,
    requirement: PluginServiceRequirement,
    projectId?: string,
  ): ServiceHandle {
    const handle = this.handles(HOST, { capability: requirement }, projectId, {
      capability: binding,
    }).capability;
    if (!handle) {
      this.check(HOST, "capability", requirement, binding);
      throw new ServiceError(
        "UNAVAILABLE",
        "Host service provider unavailable: " + binding.provider,
      );
    }
    return handle;
  }

  /** One source listener serves concurrent leases; each lease releases its registration. */
  private requestSignal(
    controller: AbortController,
    sources: readonly AbortSignal[],
  ): AbortSignal {
    const signal = controller.signal;
    const releases: (() => void)[] = [];
    const dispose = () => {
      signal.removeEventListener("abort", dispose);
      for (const release of releases) release();
      releases.length = 0;
    };
    signal.addEventListener("abort", dispose, { once: true });
    for (const source of new Set(sources)) {
      if (source.aborted) {
        controller.abort(source.reason);
        break;
      }
      let bucket = this.requestSources.get(source);
      if (!bucket) {
        const targets = new Set<AbortController>();
        const abort = () => {
          this.requestSources.delete(source);
          for (const target of targets) target.abort(source.reason);
          targets.clear();
        };
        bucket = { targets, abort };
        this.requestSources.set(source, bucket);
        source.addEventListener("abort", abort, { once: true });
      }
      const current = bucket;
      current.targets.add(controller);
      releases.push(() => {
        current.targets.delete(controller);
        if (!current.targets.size) {
          source.removeEventListener("abort", current.abort);
          if (this.requestSources.get(source) === current)
            this.requestSources.delete(source);
        }
      });
    }
    return signal;
  }

  private authorizationSignal(
    authorization: ServiceAuthorization | undefined,
    providerAuthorization: ServiceAuthorization | undefined,
    completing: boolean,
  ): AbortSignal | undefined {
    const consumer = completing
      ? authorization?.completionSignal
      : authorization?.signal;
    const provider = completing
      ? providerAuthorization?.completionSignal
      : providerAuthorization?.signal;
    if (!consumer) return provider;
    if (!provider || consumer === provider) return consumer;
    let providers = this.authorizationSignals.get(consumer);
    if (!providers)
      this.authorizationSignals.set(consumer, (providers = new WeakMap()));
    let signal = providers.get(provider);
    if (!signal) {
      signal = AbortSignal.any([consumer, provider]);
      providers.set(provider, signal);
    }
    return signal;
  }

  private lease(
    consumer: string,
    name: string,
    entry: Registered,
    requiredPermissions: readonly PluginPermission[],
    scope: ServiceCallScope | undefined,
    maximum: number,
    consumerSignal?: AbortSignal,
    completion?: CompletionChannel,
    authorization?: ServiceAuthorization,
    providerAuthorization?: ServiceAuthorization,
  ) {
    const finalization = this.finalization?.();
    finalization?.assertActive();
    const completing = !!completion || !!finalization;
    // The method and its authorization epochs are pinned for the whole channel.
    // Capture grant membership once; available() still checks live generation,
    // opaque enablement and withdrawal facts on every pull. Registries without
    // captured authorization keep their dynamic permission callback fallback.
    const permissions = (owner: string, captured?: ServiceAuthorization) => {
      if (!captured) return () => this.holds(owner, requiredPermissions);
      const granted = captured.grantedPermissions;
      const admitted = requiredPermissions.every((permission) =>
        granted.includes(permission),
      );
      return () => admitted && captured.available(completing);
    };
    const consumerAuthorized = permissions(consumer, authorization);
    const providerAuthorized = permissions(entry.owner, providerAuthorization);
    const check = () => {
      if (
        this.entries.get(name) !== entry ||
        entry.signal.aborted ||
        (!this.available(entry.owner, scope?.projectId) &&
          !completion?.available())
      )
        throw new ServiceError("UNAVAILABLE", `Service unavailable: ${name}`);
      if (
        consumerSignal?.aborted ||
        (consumer !== HOST &&
          !this.consumerAvailable(consumer, scope?.projectId) &&
          !completion?.available())
      )
        throw new ServiceError("DISABLED", "PLUGIN_DISABLED");
      if (!consumerAuthorized() || !providerAuthorized())
        throw new ServiceError(
          "PERMISSION",
          "Service permission not held: " + name,
        );
    };
    check();
    const depth = (callDepth.getStore() ?? 0) + 1;
    const requested =
      scope?.timeoutMs === undefined
        ? maximum
        : budget(scope.timeoutMs, maximum);
    const timeout =
      maximum === 0
        ? requested
        : requested === 0
          ? maximum
          : Math.min(requested, maximum);
    const owners = [
      ...new Set([...(consumer === HOST ? [] : [consumer]), entry.owner]),
    ];
    const controller = new AbortController();
    const signal = this.requestSignal(controller, [
      entry.signal,
      ...(consumerSignal ? [consumerSignal] : []),
      ...(scope?.signal ? [scope.signal] : []),
      ...(this.operationSignal ? [this.operationSignal(scope)] : []),
      ...(completion ? [completion.signal] : []),
      ...(authorization
        ? [completing ? authorization.completionSignal : authorization.signal]
        : []),
      ...(providerAuthorization
        ? [
            completing
              ? providerAuthorization.completionSignal
              : providerAuthorization.signal,
          ]
        : []),
    ]);
    const releases: (() => void)[] = [];
    let cancelDeadline = () => {};
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      try {
        cancelDeadline();
        for (const release of releases) release();
      } finally {
        controller.abort(
          new ServiceError("CANCELLED", "Service channel closed"),
        );
      }
    };
    try {
      signal.throwIfAborted();
      for (const owner of owners)
        releases.push(
          this.track(owner, scope?.projectId, controller, !!completion),
        );
      cancelDeadline = scheduleDeadline(timeout, () =>
        controller.abort(
          new ServiceError("TIMEOUT", "Service call timed out: " + name),
        ),
      );
      const callerAuthority =
        consumer === HOST
          ? undefined
          : this.callerAuthority?.(consumer, authorization, completing);
      const context: ServiceCallContext = {
        caller: consumer === HOST ? "host" : consumer,
        ...(callerAuthority ? { callerAuthority } : {}),
        depth,
        signal,
        ...(authorization || providerAuthorization
          ? {
              authorizationSignal: this.authorizationSignal(
                authorization,
                providerAuthorization,
                completing,
              )!,
            }
          : {}),
        ...(consumerSignal ? { ownerSignal: consumerSignal } : {}),
        ...(finalization ? { finalization } : {}),
        ...(scope?.projectId === undefined
          ? {}
          : { projectId: scope.projectId }),
        ...(scope?.sessionId === undefined
          ? {}
          : { sessionId: scope.sessionId }),
      };
      return {
        signal,
        check,
        close,
        context,
        abort: (error: unknown) => controller.abort(error),
        retain: <T>(operation: () => T | PromiseLike<T>): Promise<T> => {
          // Invoke synchronously, as before; retain the real promise rather than
          // raceAbort's early rejection when a provider is still unwinding.
          const work = new Promise<T>((resolve) => resolve(operation()));
          for (const owner of owners) this.retainExecution(owner, work);
          return work;
        },
      };
    } catch (error) {
      close();
      throw error;
    }
  }
  private async invoke(
    consumer: string,
    name: string,
    entry: Registered,
    method: string,
    input: unknown,
    scope?: ServiceCallScope,
    signal?: AbortSignal,
    authorization?: ServiceAuthorization,
    providerAuthorization?: ServiceAuthorization,
  ) {
    const implementation = Object.hasOwn(entry.service.methods, method)
      ? entry.service.methods[method]
      : undefined;
    if (!implementation)
      throw new ServiceError(
        "METHOD",
        `Unknown service method: ${name}.${method}`,
      );
    const lease = this.lease(
      consumer,
      name,
      entry,
      implementation.requiredPermissions ?? [],
      scope,
      budget(implementation.timeoutMs, SERVICE_CALL_TIMEOUT_MS),
      signal,
      undefined,
      authorization,
      providerAuthorization,
    );
    try {
      const payload = copy(
        input,
        "input",
        name,
        entry.service.transport === "reference",
      );
      const result = await this.dispatch(entry.owner, lease, () =>
        raceAbort(
          () => lease.retain(() => implementation.call(payload, lease.context)),
          lease.signal,
        ), toolInvocation(entry.service, method, payload, lease.context),
      );
      lease.check();
      return copy(
        result,
        "result",
        name,
        entry.service.transport === "reference",
      );
    } finally {
      lease.close();
    }
  }
  private stream(
    consumer: string,
    name: string,
    entry: Registered,
    method: string,
    input: unknown,
    scope?: ServiceCallScope,
    signal?: AbortSignal,
    authorization?: ServiceAuthorization,
    providerAuthorization?: ServiceAuthorization,
  ) {
    const implementation = Object.hasOwn(entry.service.methods, method)
      ? entry.service.methods[method]
      : undefined;
    if (!implementation?.stream)
      throw new ServiceError(
        "METHOD",
        `Unknown service stream: ${name}.${method}`,
      );
    const lease = this.lease(
      consumer,
      name,
      entry,
      implementation.requiredPermissions ?? [],
      scope,
      budget(implementation.timeoutMs, SERVICE_CHANNEL_TIMEOUT_MS),
      signal,
      undefined,
      authorization,
      providerAuthorization,
    );
    try {
      const payload = copy(
        input,
        "input",
        name,
        entry.service.transport === "reference",
      );
      const tool = toolInvocation(entry.service, method, payload, lease.context);
      const source = this.dispatch(entry.owner, lease, () =>
        implementation.stream!(payload, lease.context)[Symbol.asyncIterator](), tool,
      );
      return managedIterator(
        {
          next: () =>
            lease.retain(() =>
              this.dispatch(entry.owner, lease, () => source.next(), tool),
            ),
          ...(source.return
            ? {
                return: () =>
                  lease.retain(() =>
                    this.dispatch(entry.owner, lease, () => source.return!(), tool),
                  ),
              }
            : {}),
        },
        lease,
        (value) =>
          copy(value, "result", name, entry.service.transport === "reference"),
      );
    } catch (error) {
      lease.close();
      throw error;
    }
  }
  private subscribe(
    consumer: string,
    name: string,
    entry: Registered,
    event: string,
    scope?: ServiceCallScope,
    signal?: AbortSignal,
    authorization?: ServiceAuthorization,
    providerAuthorization?: ServiceAuthorization,
  ) {
    const implementation = Object.hasOwn(entry.service.events ?? {}, event)
      ? entry.service.events![event]
      : undefined;
    if (!implementation)
      throw new ServiceError(
        "EVENT",
        `Unknown service event: ${name}.${event}`,
      );
    const completion = implementation.completion
      ? this.retainCompletion?.(consumer, entry.owner)
      : undefined;
    const lease = this.lease(
      consumer,
      name,
      entry,
      implementation.requiredPermissions ?? [],
      scope,
      budget(implementation.timeoutMs, SERVICE_CHANNEL_TIMEOUT_MS),
      signal,
      completion,
      authorization,
      providerAuthorization,
    );
    try {
      const subscriber = {
        name,
        entry,
        event,
        consumer,
        projectId: scope?.projectId,
        sessionId: scope?.sessionId,
        signal: lease.signal,
        available: () => {
          try {
            lease.check();
            return true;
          } catch {
            return false;
          }
        },
      };
      this.subscribers.add(subscriber);
      const remove = () => this.subscribers.delete(subscriber);
      lease.signal.addEventListener("abort", remove, { once: true });
      const source = eventIterator(
        (emit) =>
          this.dispatch(entry.owner, lease, () =>
            implementation.subscribe(emit, lease.context),
          ),
        lease.signal,
        (value) =>
          copy(value, "event", name, entry.service.transport === "reference"),
        lease.abort,
      );
      return managedIterator(source, lease, (value) => value);
    } catch (error) {
      lease.close();
      throw error;
    }
  }
}
