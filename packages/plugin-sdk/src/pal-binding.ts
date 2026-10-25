import { AsyncLocalStorage } from "node:async_hooks";
import type {
  PluginContext,
  PluginContributions,
  PluginModule,
} from "@anypal/contracts";
import type { PluginRegistration } from "./registration";

interface Binding {
  context: PluginContext;
  registration?: PluginRegistration;
}
const bindings = new AsyncLocalStorage<Binding>();
// Production builds embed one SDK instance per freshly loaded plugin entry.
// This immutable owner also covers native/third-party callbacks with no ALS scope.
let moduleBinding: Binding | undefined;
let sharedModule = false;

export function currentPalBinding(requireActive = true): Binding {
  const binding =
    bindings.getStore() ?? (!sharedModule ? moduleBinding : undefined);
  if (!binding)
    throw new Error("PAL is only available in a plugin lifecycle or callback");
  if (requireActive) binding.context.signal.throwIfAborted();
  return binding;
}

/** Bind callbacks crossing the host boundary, retaining each instance's own lifetime. */
export function bindPalCallbacks<T>(
  value: T,
  binding: Binding,
  seen = new WeakMap<object, unknown>(),
): T {
  if (typeof value === "function") {
    const invoke = (receiver: unknown, args: unknown[]) => {
      binding.context.signal.throwIfAborted();
      return bindings.run(binding, () => Reflect.apply(value, receiver, args));
    };
    // Keep async rejection semantics: callers may pass the returned promise to
    // cancellation/error handlers without surrounding the call in try/catch.
    return (
      value.constructor.name === "AsyncFunction"
        ? async function (this: unknown, ...args: unknown[]) {
            return invoke(this, args);
          }
        : function (this: unknown, ...args: unknown[]) {
            return invoke(this, args);
          }
    ) as T;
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
      value: bindPalCallbacks(child, binding, seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return output;
}

export function withPalRegistration<T>(
  context: PluginContext,
  registration: PluginRegistration,
  callback: () => T,
): T {
  return bindings.run({ context, registration }, callback);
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
      const binding = { context };
      if (moduleBinding && moduleBinding.context !== context)
        sharedModule = true;
      else moduleBinding ??= binding;
      active = binding;
      return bindings.run(
        binding,
        async () =>
          bindPalCallbacks(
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
