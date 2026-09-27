import type { PluginRuntimeExtension } from "@modera/plugin-host";
import type { PluginNotification } from "@modera/contracts";

/** Narrow, injectable OS adapter keeps the plugin substrate independent of Electron. */
export function notificationExtension(
  available: (owner: string, projectId?: string) => boolean,
  deliver: (notification: PluginNotification) => Promise<{ supported: boolean }>,
): PluginRuntimeExtension {
  return {
    context(entry) {
      if (!entry.source.manifest.permissions.includes("notifications.show")) return {};
      const owner = entry.source.manifest.id;
      let lastShown = 0;
      return { notifications: {
        async show(notification, scope) {
          entry.controller?.signal.throwIfAborted();
          scope?.signal?.throwIfAborted();
          if (!available(owner, scope?.projectId)) throw new Error("Notification capability unavailable");
          if (typeof notification.title !== "string" || !notification.title.trim() || notification.title.length > 200 || typeof notification.body !== "string" || notification.body.length > 4000) throw new Error("Invalid notification text");
          if (Date.now() - lastShown < 1000) throw new Error("Notification rate limit exceeded");
          lastShown = Date.now();
          return deliver({ title: notification.title, body: notification.body, silent: notification.silent === true });
        },
      } };
    },
  };
}

export async function deliverDesktopNotification(notification: PluginNotification) {
  const { Notification } = await import("electron");
  if (!Notification.isSupported()) return { supported: false };
  const item = new Notification(notification);
  item.show();
  return { supported: true };
}
