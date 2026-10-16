import {
  definePlugin,
  declaredTools,
  type PluginModule,
  type NotificationInput,
} from "@pal/plugin-sdk";
import manifest from "../plugin.json";
import { conversationNotification } from "./publish";
export const activate: PluginModule["activate"] = async (host) => {
  const definition = manifest.declarations.provides.commands[0]!;
  const plugin = definePlugin((pal) =>
    pal.commands.register({
      ...definition,
      visibility: "public",
      async run(raw, execution) {
        if (!host.public)
          throw new Error("Public notification capability unavailable");
        return host
          .public(execution.context)
          .notification.publish(
            conversationNotification(
              raw as { title: string; body: string },
              execution.context.sessionId,
            ),
          );
      },
    }),
  );
  return {
    ...(await plugin.activate(host)),
    tools: declaredTools(manifest).map((definition) => ({
      definition,
      execute(raw, context) {
        if (!host.commands)
          throw new Error("Host command dispatcher unavailable");
        return host.commands(context).execute("pal.notifications.publish", raw);
      },
    })),
    // Temporary adapter for the unmigrated showcase consumer. Service contexts
    // have no run identity; do not invent one to enter the command dispatcher.
    services: {
      "pal.notifications.delivery": {
        contract: "modera.notification-delivery",
        apiVersion: 1,
        methods: {
          show: {
            requiredPermissions: ["notifications.show"],
            async call(raw, context) {
              if (!host.notifications)
                throw new Error("System notifications unavailable");
              const input = raw as NotificationInput;
              return host.notifications.publish(
                {
                  ...input,
                  ...(context.sessionId
                    ? {
                        target: {
                          type: "conversation" as const,
                          sessionId: context.sessionId,
                        },
                      }
                    : {}),
                },
                context,
              );
            },
          },
        },
      },
    },
  };
};
