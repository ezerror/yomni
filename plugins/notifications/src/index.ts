import { definePlugin, type PluginModule } from "@anypal/plugin-sdk";
import { declaredTools } from "@anypal/plugin-sdk/agent";
import manifest from "../pal-manifest.json";
import { conversationNotification } from "./publish";
export const activate: PluginModule["activate"] = async (host) => {
  const definition = manifest.declarations.provides.commands[0]!;
  const plugin = definePlugin((pal) =>
    pal.command.register({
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
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host.command(context).execute("pal.notifications.publish", raw);
      },
    })),
  };
};
