import type {
  PluginContext,
  PublicCapabilitiesApi,
} from "@yomni/contracts/plugin";
import type { PluginRegistration } from "./registration";
import {
  assertPalAccess,
  bindPalCallbacks,
  currentPalBinding,
  currentPalOperationContext,
  palLifetime,
} from "./pal-binding";

type Pal = Omit<PluginContext, "command" | "public" | "tasks"> &
  PublicCapabilitiesApi &
  Omit<PluginRegistration, "context" | "command" | "providers" | "slots"> & {
    command: PluginRegistration["command"] & {
      execute<T = unknown>(id: string, input: unknown): Promise<T>;
    };
    providers: NonNullable<PluginContext["providers"]> &
      PluginRegistration["providers"];
    slots: PluginRegistration["slots"];
    tasks: PublicCapabilitiesApi["tasks"] &
      import("@yomni/contracts/plugin").PluginTasksApi;
  };
const publicNames = new Set([
  "toast",
  "message",
  "dialog",
  "picker",
  "tasks",
  "notification",
]);
const contextNames = new Set([
  "lifetime",
  "signal",
  "pluginId",
  "storagePath",
  "resourcePath",
  "grantedPermissions",
  "services",
  "selectService",
  "serviceEvents",
  "providers",
  "catalog",
  "withCallPolicy",
  "command",
  "config",
  "invalidateUi",
]);
const registrationNames = new Set([
  "permissions",
  "command",
  "providers",
  "kinds",
  "slots",
  "ui",
]);

/** Module API uses the invocation's binding, never a mutable global current owner. */
export const yomni: Pal = new Proxy({} as Pal, {
  get(_target, key) {
    const binding = currentPalBinding(false);
    const runtime = binding.context as unknown as Record<PropertyKey, unknown>;
    if (binding.finalizationLease) assertPalAccess(binding, key);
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
    assertPalAccess(binding, key);
    if (key === "lifetime")
      return palLifetime(binding.context.lifetime, binding);
    const registration = binding.registration as unknown as
      | Record<PropertyKey, unknown>
      | undefined;
    if (
      !contextNames.has(String(key)) &&
      !publicNames.has(String(key)) &&
      !registrationNames.has(String(key))
    )
      return undefined;
    if (key === "command")
      return {
        register: (
          definition: Parameters<PluginRegistration["command"]["register"]>[0],
        ) => {
          assertPalAccess(binding, key);
          if (!binding.registration)
            throw new Error("Commands register only during plugin setup");
          binding.registration.command.register(
            bindPalCallbacks(definition, binding),
          );
        },
        execute: (id: string, input: unknown) => {
          assertPalAccess(binding, key);
          const client = binding.context.command?.(
            currentPalOperationContext(binding),
          );
          if (!client) throw new Error("Host commands unavailable");
          return client.execute(id, input);
        },
      };
    const source = publicNames.has(String(key))
      ? () =>
          key === "tasks"
            ? {
                ...binding.context.public?.()?.tasks,
                ...binding.context.tasks,
              }
            : (
                binding.context.public?.() as unknown as
                  | Record<PropertyKey, unknown>
                  | undefined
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
            assertPalAccess(binding, key);
            const api = source() as Record<PropertyKey, unknown> | undefined;
            const registrationApi = extra as
              | Record<PropertyKey, unknown>
              | undefined;
            const owner =
              registrationApi && method in registrationApi
                ? registrationApi
                : api;
            const value = owner?.[method];
            return typeof value === "function"
              ? (...args: unknown[]) => {
                  assertPalAccess(binding, key);
                  return Reflect.apply(
                    value,
                    owner,
                    key === "tasks" && method === "start"
                      ? args
                      : bindPalCallbacks(args, binding),
                  );
                }
              : value;
          },
        },
      );
    }
    return typeof item === "function"
      ? (...args: unknown[]) => {
          assertPalAccess(binding, key);
          return Reflect.apply(
            item,
            binding.context,
            bindPalCallbacks(args, binding),
          );
        }
      : (item ?? extra);
  },
  set() {
    throw new Error("Yomni API is read-only");
  },
});

/** @deprecated Use yomni. This alias shares the exact same owner binding. */
export { yomni as pal };
