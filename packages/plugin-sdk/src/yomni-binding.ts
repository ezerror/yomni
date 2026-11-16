import { AsyncLocalStorage } from "node:async_hooks";
import type {
  PluginContext,
  PluginContributions,
  PluginModule,
  PluginLifetime,
  PluginFinalizationLease,
  ServiceCallContext,
  PluginTasksApi,
  TaskHandle,
} from "@yomni/contracts/plugin";
import type { PluginRegistration } from "./registration";
import type { ToolContext } from "@yomni/contracts";

interface Binding {
  context: PluginContext;
  registration?: PluginRegistration;
  readonly finalizationLease?: PluginFinalizationLease;
  readonly invocationSignal?: AbortSignal;
}
const bindings = new AsyncLocalStorage<Binding>();
const operationContexts = new AsyncLocalStorage<{
  readonly owner: PluginContext;
  readonly context: ToolContext;
}>();
const callbackOrigins = new WeakMap<
  Function,
  { readonly original: Function; readonly binding: Binding }
>();

/** SDK-local invocation data only; all command authority remains in the host's current call policy. */
export function withYomniOperationContext<T>(
  owner: PluginContext,
  context: ToolContext,
  operation: () => T,
): T {
  const binding = bindings.getStore();
  if (binding && binding.context !== owner)
    throw new Error("Tool operation belongs to another SDK binding");
  return operationContexts.run({ owner, context }, operation);
}
export function currentYomniOperationContext(
  binding: Binding,
): ToolContext | undefined {
  const operation = operationContexts.getStore();
  if (!operation) return undefined;
  if (operation.owner !== binding.context)
    throw new Error("Tool operation belongs to another SDK binding");
  operation.context.signal.throwIfAborted();
  return operation.context;
}
// Production builds embed one SDK instance per freshly loaded plugin entry.
// This immutable owner also covers native/third-party callbacks with no ALS scope.
let moduleBinding: Binding | undefined;
let sharedModule = false;
const lifetimeFacades = new WeakMap<
  Binding,
  WeakMap<PluginLifetime, PluginLifetime>
>();

/** A finalizer's authority comes only from the registered lifetime callback. */
export function assertYomniBinding(binding: Binding): void {
  if (binding.finalizationLease) binding.finalizationLease.assertActive();
  else binding.context.signal.throwIfAborted();
  binding.invocationSignal?.throwIfAborted();
}

export function assertYomniAccess(binding: Binding, key: PropertyKey): void {
  if (binding.finalizationLease) {
    binding.finalizationLease.assertActive();
    if (
      !["services", "serviceEvents", "lifetime", "withCallPolicy"].includes(
        String(key),
      )
    )
      throw new Error(
        "Only completion services are available during finalization",
      );
  } else assertYomniBinding(binding);
}

/** Keep native signals intact while binding finalizers to their actual generation. */
export function yomniLifetime(
  lifetime: PluginLifetime,
  binding: Binding,
): PluginLifetime {
  let cache = lifetimeFacades.get(binding);
  if (!cache) lifetimeFacades.set(binding, (cache = new WeakMap()));
  const previous = cache.get(lifetime);
  if (previous) return previous;
  const ordinary = () => {
    if (binding.finalizationLease) {
      binding.finalizationLease.assertActive();
      throw new Error("Lifetime mutation is unavailable during finalization");
    }
  };
  const facade: PluginLifetime = {
    get signal() {
      assertLease();
      return lifetime.signal;
    },
    get revokedSignal() {
      assertLease();
      return lifetime.revokedSignal;
    },
    get phase() {
      assertLease();
      return lifetime.phase;
    },
    get generation() {
      assertLease();
      return lifetime.generation;
    },
    fork(signal) {
      ordinary();
      assertYomniBinding(binding);
      return yomniLifetime(lifetime.fork(signal), binding);
    },
    defer(dispose) {
      ordinary();
      assertYomniBinding(binding);
      return lifetime.defer(() => bindings.run(binding, dispose));
    },
    finalize(callback) {
      ordinary();
      assertYomniBinding(binding);
      return lifetime.finalize((lease) => {
        lease.assertActive();
        const { invocationSignal: _invocation, ...owner } = binding;
        const finalizing: Binding = { ...owner, finalizationLease: lease };
        return bindings.run(finalizing, () => callback(lease));
      });
    },
    quiesce(reason) {
      ordinary();
      lifetime.quiesce(reason);
    },
    drain(options) {
      ordinary();
      return lifetime.drain(options);
    },
    revoke(reason) {
      ordinary();
      lifetime.revoke(reason);
    },
    dispose(reason) {
      ordinary();
      return lifetime.dispose(reason);
    },
  };
  function assertLease() {
    binding.finalizationLease?.assertActive();
  }
  cache.set(lifetime, facade);
  return facade;
}

export function currentYomniBinding(requireActive = true): Binding {
  const binding =
    bindings.getStore() ?? (!sharedModule ? moduleBinding : undefined);
  if (!binding)
    throw new Error("Yomni is only available in a plugin lifecycle or callback");
  if (requireActive) assertYomniBinding(binding);
  return binding;
}

/** Bind callbacks crossing the host boundary, retaining each instance's own lifetime. */
export function bindYomniCallbacks<T>(
  value: T,
  binding: Binding,
  seen = new WeakMap<object, unknown>(),
): T {
  if (typeof value === "function") {
    const invoke = (receiver: unknown, args: unknown[]) => {
      assertYomniBinding(binding);
      return bindings.run(binding, () => Reflect.apply(value, receiver, args));
    };
    // Keep async rejection semantics: callers may pass the returned promise to
    // cancellation/error handlers without surrounding the call in try/catch.
    const wrapped = (
      value.constructor.name === "AsyncFunction"
        ? async function (this: unknown, ...args: unknown[]) {
            return invoke(this, args);
          }
        : function (this: unknown, ...args: unknown[]) {
            return invoke(this, args);
          }
    ) as T;
    callbackOrigins.set(wrapped as Function, { original: value, binding });
    return wrapped;
  }
  if (!value || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  )
    return value;
  if (seen.has(value)) return seen.get(value) as T;
  const output = Array.isArray(value) ? [] : Object.create(prototype);
  seen.set(value, output);
  for (const [key, child] of Object.entries(value))
    Object.defineProperty(output, key, {
      value: bindYomniCallbacks(child, binding, seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return output;
}

/** A task is a new admitted operation; its callback cannot retain a closed launching RPC. */
function backendTasks(
  context: PluginContext,
  api: PluginTasksApi,
): PluginTasksApi {
  const owner: Binding = { context };
  return {
    start: (input) => {
      const invoking = currentYomniBinding(false);
      if (invoking.context !== context)
        throw new Error("Background task belongs to another plugin");
      assertYomniAccess(invoking, "tasks");
      let callback = input.run;
      for (
        let original = callbackOrigins.get(callback);
        original;
        original = callbackOrigins.get(callback)
      ) {
        if (original.binding.context !== context)
          throw new Error("Background callback belongs to another plugin");
        callback = original.original as typeof callback;
      }
      const task = api.start({
        ...input,
        run: (execution) =>
          bindings.run({ context, invocationSignal: execution.signal }, () =>
            withYomniOperationContext(context, execution.invocation, () =>
              callback.call(input, execution),
            ),
          ),
      });
      return {
        ...task,
        subscribe(
          listener: Parameters<TaskHandle["subscribe"]>[0],
          onError?: Parameters<TaskHandle["subscribe"]>[1],
        ) {
          return task.subscribe(
            (snapshot) => {
              if (!context.signal.aborted)
                bindings.run(owner, () => listener(snapshot));
            },
            (error) => {
              if (!context.signal.aborted)
                bindings.run(owner, () => onError?.(error));
            },
          );
        },
      };
    },
  };
}

export function withYomniRegistration<T>(
  context: PluginContext,
  registration: PluginRegistration,
  callback: () => T,
): T {
  return bindings.run({ context, registration }, callback);
}

/** Only service dispatch receives the host's bounded completion authority. */
function serviceBinding(
  binding: Binding,
  context: ServiceCallContext,
): Binding {
  const lease = context.finalization;
  if (!lease) return { ...binding, invocationSignal: context.signal };
  lease.assertActive();
  const signal = AbortSignal.any([
    lease.signal,
    context.signal,
    binding.context.lifetime.revokedSignal,
  ]);
  const finalizationLease: PluginFinalizationLease = {
    generation: lease.generation,
    signal,
    deadline: lease.deadline,
    assertActive() {
      lease.assertActive();
      signal.throwIfAborted();
    },
  };
  return { ...binding, finalizationLease, invocationSignal: signal };
}

function bindServiceCall<Args extends [unknown, ServiceCallContext], Result>(
  callback: (...args: Args) => Result,
  binding: Binding,
): (...args: Args) => Result {
  const invoke = (receiver: unknown, args: Args) => {
    const selected = serviceBinding(binding, args[1]);
    assertYomniBinding(selected);
    return bindings.run(selected, () =>
      Reflect.apply(callback, receiver, args),
    );
  };
  return (
    callback.constructor.name === "AsyncFunction"
      ? async function (this: unknown, ...args: Args) {
          return invoke(this, args);
        }
      : function (this: unknown, ...args: Args) {
          return invoke(this, args);
        }
  ) as (...args: Args) => Result;
}

function bindServiceStream(
  callback: (
    input: unknown,
    context: ServiceCallContext,
  ) => AsyncIterable<unknown>,
  binding: Binding,
): typeof callback {
  return function (this: unknown, input, context) {
    const selected = serviceBinding(binding, context);
    assertYomniBinding(selected);
    const source = bindings.run(selected, () =>
      callback.call(this, input, context),
    );
    const iterator = bindings.run(selected, () =>
      source[Symbol.asyncIterator](),
    );
    const bound: AsyncIterableIterator<unknown> = {
      [Symbol.asyncIterator]() {
        return bound;
      },
      async next(...args: [] | [unknown]) {
        assertYomniBinding(selected);
        return bindings.run(selected, () => iterator.next(...args));
      },
      async return(value?: unknown) {
        // Iterator cleanup must run after cancellation; SDK access inside it stays revoked.
        return bindings.run(
          selected,
          () =>
            iterator.return?.(value) ??
            Promise.resolve({ done: true as const, value }),
        );
      },
      async throw(error?: unknown) {
        assertYomniBinding(selected);
        return bindings.run(
          selected,
          () => iterator.throw?.(error) ?? Promise.reject(error),
        );
      },
    };
    return bound;
  };
}

function bindPluginContributions(
  value: PluginContributions | void,
  binding: Binding,
): PluginContributions | void {
  if (!value) return value;
  const { services, ...ordinary } = value;
  const bound = bindYomniCallbacks(ordinary, binding);
  if (!services) return bound;
  return {
    ...bound,
    services: Object.fromEntries(
      Object.entries(services).map(([id, service]) => [
        id,
        {
          ...service,
          methods: Object.fromEntries(
            Object.entries(service.methods).map(([name, method]) => [
              name,
              {
                ...method,
                call: bindServiceCall(method.call, binding),
                ...(method.stream
                  ? { stream: bindServiceStream(method.stream, binding) }
                  : {}),
              },
            ]),
          ),
          ...(service.events
            ? {
                events: Object.fromEntries(
                  Object.entries(service.events).map(([name, event]) => [
                    name,
                    {
                      ...event,
                      subscribe: bindServiceCall(event.subscribe, binding),
                    },
                  ]),
                ),
              }
            : {}),
        },
      ]),
    ),
  };
}

/** Build-generated entry uses this internally; plugin authors never bind an identity. */
export function bindPluginModule(module: PluginModule): PluginModule {
  let active: Binding | undefined;
  return {
    async activate(context) {
      if (active)
        throw new Error(
          "Plugin module is already activated; load a fresh entry",
        );
      const taskApi = context.tasks;
      if (taskApi) {
        const platform = context;
        let tasks!: PluginTasksApi;
        context = new Proxy(platform, {
          get: (target, key) =>
            key === "tasks" ? tasks : Reflect.get(target, key, target),
        });
        tasks = backendTasks(context, taskApi);
      }
      const binding = { context };
      if (moduleBinding && moduleBinding.context !== context)
        sharedModule = true;
      else moduleBinding ??= binding;
      active = binding;
      return bindings.run(
        binding,
        async () =>
          bindPluginContributions(
            await module.activate(context),
            binding,
          ) as PluginContributions | void,
      );
    },
    ...(module.deactivate
      ? { deactivate: () => bindings.run(active!, () => module.deactivate!()) }
      : {}),
  };
}
