import type { GlobalShortcut } from "electron";
import type { PluginSource } from "@yomni/plugin-host";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  GLOBAL_SHORTCUT_PERMISSION,
  GLOBAL_SHORTCUTS_CONTRACT,
  type GlobalShortcutLease,
  type GlobalShortcutRegistration,
} from "@yomni/contracts/global-shortcuts";
import type { ServiceCallContext } from "@yomni/contracts/plugin";
import { findNativeWindow, withNativeWindow } from "./native-window-context";

type NativeShortcuts = Pick<
  GlobalShortcut,
  "isRegistered" | "register" | "unregister"
>;
const owner = GLOBAL_SHORTCUTS_CONTRACT.contract;
const group = {
  id: owner,
  title: "Keyboard shortcuts",
  locales: { zh: { title: "快捷键" } },
};
const permission = {
  id: GLOBAL_SHORTCUT_PERMISSION,
  scope: "global" as const,
  title: "Register global shortcuts",
  description:
    "Run a plugin action when its shortcut is pressed while another application is active.",
};
const locales = {
  zh: {
    title: "注册全局快捷键",
    description: "在使用其他应用时，按下快捷键触发插件操作。",
  },
};

/** The caller owns only its accelerator and the authority that created it. */
function register(
  native: NativeShortcuts,
  value: unknown,
  context: ServiceCallContext,
  provider: AbortSignal,
): GlobalShortcutLease {
  assertServiceCallPermissions(context, [GLOBAL_SHORTCUT_PERMISSION]);
  const { accelerator, onPressed } = (value ??
    {}) as Partial<GlobalShortcutRegistration>;
  if (
    typeof accelerator !== "string" ||
    !accelerator.trim() ||
    typeof onPressed !== "function"
  )
    throw new Error("Choose a keyboard shortcut and its action.");
  const binding = accelerator.trim();
  if (native.isRegistered(binding))
    throw new Error("This shortcut is in use. Choose another combination.");
  const window = findNativeWindow();
  const lifetime = new AbortController();
  const authorized = AbortSignal.any([
    provider,
    context.callerAuthority.signal,
    ...(context.ownerSignal ? [context.ownerSignal] : []),
    ...(context.authorizationSignal ? [context.authorizationSignal] : []),
  ]);
  authorized.throwIfAborted();
  const release = () => {
    if (lifetime.signal.aborted) return;
    authorized.removeEventListener("abort", release);
    window?.removeListener("closed", release);
    native.unregister(binding);
    lifetime.abort();
  };
  let busy = false;
  const press = async () => {
    if (lifetime.signal.aborted) return;
    if (
      authorized.aborted ||
      !context.callerAuthority.available() ||
      window?.isDestroyed()
    ) {
      release();
      return;
    }
    if (busy) return;
    busy = true;
    try {
      if (window)
        await withNativeWindow(window, () => onPressed(lifetime.signal));
      else await onPressed(lifetime.signal);
    } catch (error) {
      if (!lifetime.signal.aborted)
        console.warn("Global shortcut action failed", context.caller, error);
    } finally {
      busy = false;
    }
  };
  if (!native.register(binding, () => void press()))
    throw new Error(
      "This shortcut is unavailable. Choose another combination.",
    );
  authorized.addEventListener("abort", release, { once: true });
  window?.once("closed", release);
  return { signal: lifetime.signal, release };
}

export function globalShortcutsSource(native: NativeShortcuts): PluginSource {
  const service = owner + ".bindings";
  return {
    manifest: {
      id: owner,
      name: "Global keyboard shortcuts",
      locales: { zh: { name: "全局快捷键" } },
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      contributions: ["permissions", "services"],
      permissions: [permission.id],
      declarations: {
        provides: {
          permissions: [permission],
          access: [
            {
              ...permission,
              locales,
              group,
              effect: "execute",
              target: { kind: "permission", id: permission.id },
            },
            {
              ...permission,
              locales,
              group,
              id: owner + ".bindings.register",
              effect: "execute",
              target: {
                kind: "service-method",
                contract: owner,
                operation: "register",
              },
            },
          ],
        },
      },
      provides: { [service]: GLOBAL_SHORTCUTS_CONTRACT },
    },
    load: async () => ({
      activate: async (host) => ({
        permissions: [permission],
        services: {
          [service]: {
            ...GLOBAL_SHORTCUTS_CONTRACT,
            methods: {
              register: {
                requiredPermissions: [permission.id],
                async call(value, context) {
                  return register(native, value, context, host.signal);
                },
              },
            },
          },
        },
      }),
    }),
  };
}
