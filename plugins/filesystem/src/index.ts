import { ResourceContentClient } from "@yomni/plugin-sdk/resource-content";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { composerSourceContributions } from "@yomni/plugin-sdk/composer-source";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginCommandDeclaration } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { declaredTool, type ToolContext } from "@yomni/plugin-sdk/agent";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { readWorkspace } from "./read";
import { WorkspaceWriter } from "./write";
import { registerPresentation } from "./ui";
import { workspaceMentions } from "./composer";
import { withFileCommands } from "./files";
import { FileChangeEvents } from "./change-events";
import { StreamingFilePreview } from "./stream-preview";
import { createFilesystemByteService } from "./byte-service";
import { pdfTextExtractor } from "./media-extractor";
import {
  DocumentAttachmentExtractor,
  type DocumentAttachmentInput,
} from "./attachment-document";

const activateContributions: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const documents = new DocumentAttachmentExtractor();
  host.signal.addEventListener("abort", () => documents.clear(), {
    once: true,
  });
  const changeEvents = new FileChangeEvents(
    (context) =>
      host.serviceEvents?.hasSubscribers(
        "yomni.filesystem.changes",
        "applied",
        context,
      ) ?? false,
  );
  const streamingPreview = new StreamingFilePreview();
  const writer = new WorkspaceWriter(
    undefined,
    async (context) => {
      const values = (await host.config?.read())?.values;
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
  const registered = await definePlugin((yomni) => {
    for (const provider of manifest.declarations.provides.providers)
      yomni.providers.register(provider);
    for (const definition of manifest.declarations.provides.commands.filter(
      (c) => !c.id.includes(".presentation."),
    )) {
      yomni.command.register({
        ...(definition as PluginCommandDeclaration),
        requiredPermissions: definition.requiredPermissions,
        inputSchema: definition.inputSchema,
        run: (input, execution) => {
          if (definition.id === "yomni.filesystem.extract-attachment") {
            if (!host.resourcePath)
              throw new Error(
                "The document parser is unavailable. Reinstall the Filesystem plugin and try again",
              );
            return documents.read(
              input as DocumentAttachmentInput,
              new ResourceContentClient(
                { read: host.services?.resourceRead },
                {
                  ...(execution.context.projectId
                    ? { projectId: execution.context.projectId }
                    : {}),
                  ...(execution.context.sessionId
                    ? { sessionId: execution.context.sessionId }
                    : {}),
                  signal: execution.context.signal,
                },
              ),
              execution.context.signal,
              host.resourcePath,
              pdfTextExtractor(host, execution.context),
            );
          }
          return withFileCommands(execution.command, async () => {
            const action = definition.id.slice("yomni.filesystem.".length);
            if (action.startsWith("preview-")) {
              const operation = action.slice("preview-".length) as
                | "create"
                | "edit"
                | "copy";
              return writer.execute(
                operation,
                {
                  ...(input as Record<string, unknown>),
                  [operation === "copy" ? "phase" : "mode"]: "preview",
                },
                execution.context,
              );
            }
            if (action === "read") {
              const { context } = execution;
              return readWorkspace(
                input,
                context,
                host.resourcePath,
                context.toolCallId && context.runId
                  ? (requested, target, hash) =>
                      writer.observeRead(context, requested, target, hash)
                  : undefined,
                pdfTextExtractor(host, context),
              );
            }
            return writer.execute(
              action as "create" | "edit" | "copy",
              input,
              execution.context,
            );
          });
        },
      });
    }
    registerPresentation(yomni);
  }).activate(host);
  const actions = [
    ["filesystem_read", "read"],
    ["filesystem_create", "create"],
    ["filesystem_replace_edit", "edit"],
    ["filesystem_copy", "copy"],
  ] as const;
  return {
    ...registered,
    services: {
      "yomni.filesystem.changes": changeEvents.service,
      "yomni.filesystem.bytes": createFilesystemByteService(host),
    },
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
      ...(action === "create" || action === "edit"
        ? {
            observeInputDelta: (delta: string, context: ToolContext) => {
              const preview = streamingPreview.accept(action, delta, context);
              if (preview?.path)
                changeEvents.publishPreview(context, {
                  path: preview.path,
                  added: preview.added,
                  removed: preview.removed,
                });
              return preview;
            },
            clearInputPreview: (context: ToolContext) => {
              streamingPreview.clear(context);
              changeEvents.publishPreview(context);
            },
          }
        : {}),
      ...(action === "read"
        ? {}
        : {
            prepare: async (raw: unknown, context: ToolContext) => {
              streamingPreview.clear(context);
              await context.reportProgress?.("正在校验文件改动");
              const input = raw as Record<string, unknown>;
              const key = action === "copy" ? "phase" : "mode";
              const { restartSafeApproval, ...preview } = (await client(context).execute(
                `yomni.filesystem.preview-${action}`,
                input,
              )) as { previewId: string; restartSafeApproval?: string };
              await context.reportProgress?.("文件改动已准备，等待执行");
              return {
                input: {
                  ...input,
                  [key]: "apply",
                  previewId: preview.previewId,
                },
                preview,
                ...(restartSafeApproval === undefined
                  ? {}
                  : { restartSafeApproval }),
                dispose: () => writer.discard(preview.previewId),
              };
            },
          }),
      execute: async (input: unknown, context: ToolContext) => {
        if (action !== "read") await context.reportProgress?.("正在写入文件");
        return client(context).execute(`yomni.filesystem.${action}`, input);
      },
    })),
  };
};

export const activate: typeof activateContributions = async (host) =>
  composerSourceContributions(
    host,
    toolProviderContributions(
      host,
      agentSupportContributions(
        host,
        (await activateContributions(host)) ?? {},
      ),
    ),
  );
