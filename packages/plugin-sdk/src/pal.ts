import type { PluginContext, PublicCapabilitiesApi } from "@anypal/contracts";
import type { PluginRegistration } from "./registration";
import { bindPalCallbacks, currentPalBinding } from "./pal-binding";

type Pal = Omit<PluginContext, "command" | "public"> &
  PublicCapabilitiesApi &
  Omit<PluginRegistration, "context" | "command" | "providers" | "slots"> & {
    command: PluginRegistration["command"] & {
      execute<T = unknown>(id: string, input: unknown): Promise<T>;
    };
    providers: NonNullable<PluginContext["providers"]> &
      PluginRegistration["providers"];
    slots: PluginRegistration["slots"];
  };
const publicNames = new Set([
  "toast",
  "message",
  "dialog",
  "picker",
  "tasks",
  "notification",
]);

/** Module API uses the invocation's binding, never a mutable global current owner. */
export const pal: Pal = new Proxy({} as Pal, {
  get(_target, key) {
    const binding = currentPalBinding(false);
    const runtime = binding.context as unknown as Record<PropertyKey, unknown>;
    if (
      [
        "signal",
        "pluginId",
        "storagePath",
        "resourcePath",
        "grantedPermissions",
      ].includes(String(key))
    )
      return runtime[key];
    binding.context.signal.throwIfAborted();
    const registration = binding.registration as unknown as
      Record<PropertyKey, unknown> | undefined;
    if (key === "command")
      return {
        register: (
          definition: Parameters<PluginRegistration["command"]["register"]>[0],
        ) => {
          if (!binding.registration)
            throw new Error("Commands register only during plugin setup");
          binding.registration.command.register(
            bindPalCallbacks(definition, binding),
          );
        },
        execute: (id: string, input: unknown) => {
          binding.context.signal.throwIfAborted();
          const client = binding.context.command?.();
          if (!client) throw new Error("Host commands unavailable");
          return client.execute(id, input);
        },
      };
    const source = publicNames.has(String(key))
      ? () =>
          (
            binding.context.public?.() as unknown as
              Record<PropertyKey, unknown> | undefined
          )?.[key]
      : () => runtime[key];
    const item = source();
    const extra = registration?.[key];
    if (
      item &&
      typeof item === "object" &&
      ![Object.prototype, null].includes(Object.getPrototypeOf(item))
    )
      return item;
    if (
      (item && typeof item === "object") ||
      (extra && typeof extra === "object")
    ) {
      return new Proxy(
        {},
        {
          get(_object, method) {
            binding.context.signal.throwIfAborted();
            const api = source() as Record<PropertyKey, unknown> | undefined;
            const registrationApi = extra as
              Record<PropertyKey, unknown> | undefined;
            const owner =
              registrationApi && method in registrationApi
                ? registrationApi
                : api;
            const value = owner?.[method];
            return typeof value === "function"
              ? (...args: unknown[]) => {
                  binding.context.signal.throwIfAborted();
                  return Reflect.apply(
                    value,
                    owner,
                    bindPalCallbacks(args, binding),
                  );
                }
              : value;
          },
        },
      );
    }
    return typeof item === "function"
      ? (...args: unknown[]) => {
          binding.context.signal.throwIfAborted();
          return Reflect.apply(
            item,
            binding.context,
            bindPalCallbacks(args, binding),
          );
        }
      : (item ?? extra);
  },
  set() {
    throw new Error("PAL API is read-only");
  },
});
