import type { PluginCommandDeclaration } from "@pal/contracts";
import manifest from "../pal-manifest.json";
import {
  declaredTool,
  definePlugin,
  type PluginModule,
  type ToolContext,
} from "@pal/plugin-sdk";
import { readWorkspace } from "./read";
import { WorkspaceWriter } from "./write";
import { registerPresentation } from "./ui";
import { workspaceMentions } from "./composer";
import { withFileCommands } from "./files";
import { FileChangeEvents } from "./change-events";

export const activate: PluginModule["activate"] = async (host) => {
  const changeEvents = new FileChangeEvents(
    (context) =>
      host.serviceEvents?.hasSubscribers(
        "pal.filesystem.changes",
        "applied",
        context,
      ) ?? false,
  );
  const writer = new WorkspaceWriter(
    undefined,
    async (context) => {
      const values = (await host.config?.read(context.projectId))?.values;
      return {
        autoFormat: values?.autoFormat === true,
        fuzzyMatching: values?.fuzzyMatching === true,
      };
    },
    (context, changes) => changeEvents.publish(context, changes),
  );
  host.signal.addEventListener("abort", () => writer.clear(), { once: true });
  const client = (context: ToolContext) => {
    const commands = host.command?.(context);
    if (!commands) throw new Error("Host command client unavailable");
    return commands;
  };
  const registered = await definePlugin((pal) => {
    for (const definition of manifest.declarations.provides.commands.filter(
      (c) => !c.id.includes(".presentation."),
    )) {
      pal.command.register({
        ...(definition as PluginCommandDeclaration),
        requiredPermissions: definition.requiredPermissions,
        inputSchema: definition.inputSchema,
        run: (input, execution) =>
          withFileCommands(execution.command, async () => {
            const action = definition.id.slice("pal.filesystem.".length);
            if (action === "read")
              return readWorkspace(input, execution.context, host.resourcePath);
            return writer.execute(
              action as "create" | "edit" | "copy",
              input,
              execution.context,
            );
          }),
      });
    }
    registerPresentation(pal);
  }).activate(host);
  const actions = [
    ["filesystem_read", "read"],
    ["filesystem_create", "create"],
    ["filesystem_replace_edit", "edit"],
    ["filesystem_copy", "copy"],
  ] as const;
  return {
    ...registered,
    services: { "pal.filesystem.changes": changeEvents.service },
    composer: [
      {
        ...workspaceMentions,
        search: (request, context) =>
          withFileCommands(client(context), () =>
            workspaceMentions.search!(request, context),
          ),
        resolve: (request, context) =>
          withFileCommands(client(context), () =>
            workspaceMentions.resolve!(request, context),
          ),
      },
    ],
    tools: actions.map(([id, action]) => ({
      definition: declaredTool(manifest, id),
      isAvailable: () => true,
      ...(action === "read"
        ? {}
        : {
            prepare: async (raw: unknown, context: ToolContext) => {
              const input = raw as Record<string, unknown>;
              const key = action === "copy" ? "phase" : "mode";
              const preview = (await client(context).execute(
                `pal.filesystem.${action}`,
                { ...input, [key]: "preview" },
              )) as { previewId: string };
              return {
                input: {
                  ...input,
                  [key]: "apply",
                  previewId: preview.previewId,
                },
                preview,
                dispose: () => writer.discard(preview.previewId),
              };
            },
          }),
      execute: (input: unknown, context: ToolContext) =>
        client(context).execute(`pal.filesystem.${action}`, input),
    })),
  };
};
