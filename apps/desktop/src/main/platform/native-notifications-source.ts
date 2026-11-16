import { Notification } from "electron";
import { z } from "zod";
import type { PluginSource } from "@yomni/plugin-host";
import type {
  PluginAccessDefinition,
  PluginContext,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts";
import {
  NATIVE_NOTIFICATIONS,
  type NativeNotificationEvent,
} from "@yomni/contracts/notifications-entry";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";

export const NATIVE_NOTIFICATIONS_OWNER = "yomni.platform-native-notifications";
export interface NativeNotificationObject {
  on(event: "click" | "close" | "failed", callback: () => void): unknown;
  show(): void;
  close(): void;
}
export interface NativeNotificationPrimitives {
  supported(): boolean;
  create(input: {
    title: string;
    body: string;
    silent: boolean;
  }): NativeNotificationObject;
}
const empty = z.object({}).strict();
const idInput = z.object({ id: z.string().min(1).max(200) }).strict();
const showInput = idInput
  .extend({
    title: z.string().min(1).max(200),
    body: z.string().max(4000),
    silent: z.boolean(),
  })
  .strict();
const group = {
  id: "yomni.platform.notifications",
  title: "Native notifications",
  locales: { zh: { title: "原生通知" } },
};
const operations = [
  [
    "supported",
    "Check native notification support",
    "Check whether the operating system supports native notifications",
    "检查原生通知支持",
    "检查操作系统是否支持原生通知",
    "read",
  ],
  [
    "show",
    "Show a native notification",
    "Display the supplied plain-text title and message using the operating system",
    "显示原生通知",
    "通过操作系统显示所提供的纯文本标题和消息",
    "external",
  ],
  [
    "close",
    "Close a native notification",
    "Close a native notification created by this caller",
    "关闭原生通知",
    "关闭本调用方创建的原生通知",
    "write",
  ],
] as const;
const access: PluginAccessDefinition[] = operations.map(
  ([operation, title, description, zhTitle, zhDescription, effect]) => ({
    id: `${NATIVE_NOTIFICATIONS_OWNER}.${operation}`,
    title,
    description,
    effect,
    scope: "global",
    group,
    locales: { zh: { title: zhTitle, description: zhDescription } },
    target: {
      kind: "service-method",
      contract: NATIVE_NOTIFICATIONS.contract,
      operation,
    },
  }),
);
access.push({
  id: `${NATIVE_NOTIFICATIONS_OWNER}.event`,
  title: "Follow native notification events",
  description:
    "Receive native notification clicks, closures and display failures for this caller",
  effect: "observe",
  scope: "global",
  group,
  locales: {
    zh: {
      title: "订阅原生通知事件",
      description: "接收本调用方原生通知的点击、关闭和显示失败事件",
    },
  },
  target: {
    kind: "service-event",
    contract: NATIVE_NOTIFICATIONS.contract,
    operation: "event",
  },
});

/** Electron objects only. Message history, delivery rules and navigation live in the consumer. */
export function nativeNotificationsSource(
  native: NativeNotificationPrimitives = {
    supported: () => Notification.isSupported(),
    create: (input) => new Notification(input),
  },
): PluginSource {
  return {
    manifest: {
      id: NATIVE_NOTIFICATIONS_OWNER,
      name: "Native Notifications",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.notifications.show"],
      contributions: ["services"],
      provides: {
        [`${NATIVE_NOTIFICATIONS_OWNER}.native`]: NATIVE_NOTIFICATIONS,
      },
      declarations: { provides: { access } },
    },
    load: async () => ({
      activate: async (host: PluginContext) => {
        const objects = new Map<
          string,
          {
            owner: string;
            id: string;
            object: NativeNotificationObject;
            detach(): void;
          }
        >();
        const listeners = new Map<
          string,
          Set<(event: NativeNotificationEvent) => void>
        >();
        const key = (owner: string, id: string) => JSON.stringify([owner, id]);
        const emit = (owner: string, event: NativeNotificationEvent) => {
          for (const listener of listeners.get(owner) ?? []) listener(event);
        };
        host.lifetime.defer(() => {
          for (const entry of objects.values()) {
            entry.detach();
            entry.object.close();
          }
          objects.clear();
          listeners.clear();
        });
        const method = (
          readOnly: boolean,
          call: (input: unknown, context: ServiceCallContext) => unknown,
        ): PluginServiceMethod => ({
          requiredPermissions: ["yomni.notifications.show"],
          call: async (input, context) => {
            assertServiceCallPermissions(context, ["yomni.notifications.show"], {
              readOnly,
            });
            return call(input, context);
          },
        });
        return {
          services: {
            [`${NATIVE_NOTIFICATIONS_OWNER}.native`]: {
              ...NATIVE_NOTIFICATIONS,
              methods: {
                supported: method(true, (input) => {
                  empty.parse(input);
                  return native.supported();
                }),
                show: method(false, (raw, context) => {
                  const { id, ...input } = showInput.parse(raw);
                  const owned = key(context.caller, id);
                  const previous = objects.get(owned);
                  if (previous) {
                    previous.detach();
                    objects.delete(owned);
                    previous.object.close();
                  }
                  if (!native.supported()) return false;
                  const object = native.create(input);
                  const signal = context.ownerSignal;
                  const release = () => {
                    if (objects.get(owned) !== entry) return;
                    objects.delete(owned);
                    entry.detach();
                    object.close();
                  };
                  const entry = {
                    owner: context.caller,
                    id,
                    object,
                    detach: () => signal?.removeEventListener("abort", release),
                  };
                  objects.set(owned, entry);
                  signal?.addEventListener("abort", release, { once: true });
                  if (signal?.aborted) {
                    release();
                    return false;
                  }
                  object.on("click", () =>
                    emit(entry.owner, { id, type: "click" }),
                  );
                  for (const event of ["close", "failed"] as const)
                    object.on(event, () => {
                      if (objects.get(owned) !== entry) return;
                      objects.delete(owned);
                      entry.detach();
                      emit(entry.owner, {
                        id,
                        type: event === "close" ? "closed" : "failed",
                      });
                    });
                  object.show();
                  return true;
                }),
                close: method(false, (input, context) => {
                  const { id } = idInput.parse(input);
                  const owned = key(context.caller, id);
                  const entry = objects.get(owned);
                  objects.delete(owned);
                  if (entry) {
                    entry.detach();
                    entry.object.close();
                  }
                }),
              },
              events: {
                event: {
                  requiredPermissions: ["yomni.notifications.show"],
                  subscribe(emitEvent, context) {
                    const values = listeners.get(context.caller) ?? new Set();
                    const listener = (event: NativeNotificationEvent) =>
                      emitEvent(event);
                    values.add(listener);
                    listeners.set(context.caller, values);
                    return () => {
                      values.delete(listener);
                      if (!values.size) listeners.delete(context.caller);
                    };
                  },
                },
              },
            },
          },
        };
      },
    }),
  };
}
