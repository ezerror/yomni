import type { PluginRuntimeExtension } from "@modera/plugin-host";
import type { NotificationService } from "../notifications/notification-service";

/** Narrow, injectable OS adapter keeps the plugin substrate independent of Electron. */
export function notificationExtension(
  available: (owner: string, projectId?: string) => boolean,
  getService: () => Pick<NotificationService, "publish" | "update"> | undefined,
): PluginRuntimeExtension {
  return {
    context(entry) {
      if (!entry.source.manifest.permissions.includes("notifications.show"))
        return {};
      const owner = entry.source.manifest.id;
      const authorize = (scope?: {
        projectId?: string;
        signal?: AbortSignal;
      }) => {
        entry.controller?.signal.throwIfAborted();
        scope?.signal?.throwIfAborted();
        if (!available(owner, scope?.projectId))
          throw new Error("Notification capability unavailable");
        const service = getService();
        if (!service) throw new Error("System notifications unavailable");
        return service;
      };
      return {
        notifications: {
          async publish(notification, scope) {
            return authorize(scope).publish(
              owner,
              entry.source.manifest.name,
              notification,
              scope?.projectId,
            );
          },
          async update(id, patch, scope) {
            await authorize(scope).update(owner, id, patch, scope?.projectId);
          },
          async show(notification, scope) {
            entry.controller?.signal.throwIfAborted();
            scope?.signal?.throwIfAborted();
            if (!available(owner, scope?.projectId))
              throw new Error("Notification capability unavailable");
            if (
              typeof notification.title !== "string" ||
              !notification.title.trim() ||
              notification.title.length > 200 ||
              typeof notification.body !== "string" ||
              notification.body.length > 4000
            )
              throw new Error("Invalid notification text");
            await authorize(scope).publish(
              owner,
              entry.source.manifest.name,
              { title: notification.title, body: notification.body },
              scope?.projectId,
            );
            return { supported: true };
          },
        },
      };
    },
  };
}
