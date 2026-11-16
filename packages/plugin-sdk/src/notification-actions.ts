import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  NOTIFICATION_ACTIONS,
  type NotificationActionInvocation,
} from "@yomni/contracts/notifications-entry";
import { assertServiceCallPermissions } from "./service-authority";
import { withYomniOperationContext } from "./yomni-binding";

/** Action callbacks stay in their source generation; the notification owner sends only values. */
export function createNotificationActions(
  host: PluginContext,
  handlers: Readonly<
    Record<
      string,
      (
        input: NotificationActionInvocation,
        context: ServiceCallContext,
      ) => Promise<void> | void
    >
  >,
): PluginService {
  return {
    ...NOTIFICATION_ACTIONS,
    methods: {
      invoke: {
        requiredPermissions: ["yomni.notifications.manage"],

        async call(raw, context) {
          assertServiceCallPermissions(context, ["yomni.notifications.manage"]);
          const input = raw as NotificationActionInvocation;
          if (
            !input ||
            typeof input.id !== "string" ||
            typeof input.notificationId !== "string" ||
            !input.values ||
            !Array.isArray(input.values.selected) ||
            input.values.selected.some((id) => typeof id !== "string") ||
            typeof input.values.text !== "string"
          )
            throw new Error(
              "Choose a current notification action before continuing",
            );
          const callback = handlers[input.id];
          if (!callback)
            throw new Error(
              "This action is no longer available. Open the original conversation to continue",
            );
          await withYomniOperationContext(
            host,
            {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              sessionId: context.sessionId ?? "",
              runId: "",
              signal: context.signal,
            },
            () => callback(input, context),
          );
        },
      },
    },
  };
}
