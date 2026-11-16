import { DirectoryGrantsClient } from "@yomni/plugin-sdk/directory-grants";
import { VisualizationDirectories } from "./source-directories";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import {
  createSkillSource,
  createDirectorySkillResources,
} from "@yomni/plugin-sdk/skill-source";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { WorkspacePluginCapabilities } from "@yomni/plugin-sdk/workspace";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { declaredTool, type ToolContext } from "@yomni/plugin-sdk/agent";
import manifest from "../yomni-manifest.json";
import { VisualizationStore } from "./store";
import { visualizationSourceDirectory } from "./directories";
import { visualizationDirective } from "./reference";
import { visualizationDocument, visualizationTheme } from "./runtime";
import {
  inspectVisualizationPreview,
  interactWithVisualization,
} from "./preview";

type DomainPluginContext = PluginContext &
  WorkspacePluginCapabilities &
  DesktopPluginCapabilities;

const pathSchema = z.string().min(1).max(2000);
const reference = z
  .object({
    path: pathSchema,
    title: z.string().max(200).optional(),
    mode: z.literal("wide").optional(),
  })
  .strict();
function scope(context: ToolContext) {
  if (!context.sessionId) throw new Error("Bound conversation required");
  return {
    ...(context.projectId ? { projectId: context.projectId } : {}),
    sessionId: context.sessionId,
    signal: context.signal,
    ...(context.workspacePath ? { workspacePath: context.workspacePath } : {}),
  };
}
const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    workspaceServices(host);
    if (!host.services?.directoryGrants)
      throw new Error(
        "Enable plugin directory grants before using visualizations",
      );
    const directories = new VisualizationDirectories(
      join(host.storagePath, "artifacts"),
      new DirectoryGrantsClient(host.services.directoryGrants),
      host.lifetime,
    );
    await directories.initialize();
    const boundScope = async (context: ToolContext) => {
      if (!context.sessionId)
        throw new Error(
          "Choose an active conversation before using visualizations",
        );
      const directory = await directories.directory(
        {
          ...(context.projectId ? { projectId: context.projectId } : {}),
          sessionId: context.sessionId,
        },
        context.signal,
      );
      return {
        ...scope(context),
        artifactPath: directory.path,
        sourceRoot: directory.writablePath,
      };
    };
    const store = new VisualizationStore(
      join(host.storagePath, "artifacts"),
      async (bound, path) => {
        if (!host.services?.history)
          throw new Error("Conversation history service unavailable");
        const result = (await host.services.history.call(
          "inheritedOrigins",
          {
            sessionId: bound.sessionId,
            text: JSON.stringify(path).slice(1, -1),
          },
          {
            projectId: bound.projectId,
            sessionId: bound.sessionId,
            signal: bound.signal,
          },
        )) as { sessionIds: string[] };
        return result.sessionIds;
      },
    );
    const ui = await definePlugin<DomainPluginContext>((yomni) => {
      for (const command of manifest.declarations.provides.commands)
        yomni.command.register({
          ...command,
          visibility: "private",
          run: async (input, execution) => {
            const value = z
              .object({ path: pathSchema, state: z.unknown().optional() })
              .strict()
              .parse(input);
            const bound = await boundScope(execution.context);
            if (command.id === "yomni.visualize.state") {
              await store.saveState(bound, value.path, value.state);
              return null;
            }
            return store.read(bound, value.path);
          },
        });
      yomni.ui.register({
        id: "yomni.visualize.content",
        slot: "yomni.ui.panel",
        hostRenderer: "visualization",
        messagePresentation: true,
        contentDirective: "visualize",
        sandboxDocuments: true,
        requiredPermissions: [
          "yomni.storage.read",
          "yomni.storage.write",
          "yomni.browser.control",
        ],
        commands: manifest.declarations.provides.commands.map((x) => x.id),
        commandInvalidation: "manual",
        commandLimits: {
          maxInputChars: 65536,
          maxResultChars: 3 * 1024 * 1024,
          timeoutMs: 15000,
        },
        render: async (request) => ({
          title: "Visualization",
          children: [],
          data: {
            reference: reference.parse(JSON.parse(request.resource || "{}")),
          },
        }),
      });
    }).activate(host);
    return {
      ...ui,
      services: {
        ...ui?.services,
        "yomni.visualize.skill-source": createSkillSource(
          host,
          [
            {
              ...manifest.skills[0]!,
              ...createDirectorySkillResources(
                join(host.resourcePath!, "skills/visualize"),
              ),
              read: async (scope, execution) => {
                if (!execution || !scope.sessionId)
                  throw new Error(
                    "Invoke this skill from an active conversation run",
                  );
                const context: ToolContext = {
                  ...(scope.projectId ? { projectId: scope.projectId } : {}),
                  sessionId: scope.sessionId,
                  runId: execution.runId,
                  signal: scope.signal,
                };
                const bound = await boundScope(context);
                const directory = pathToFileURL(
                  visualizationSourceDirectory(bound.sourceRoot, context.runId),
                ).href;
                const instructions = await readFile(
                  join(host.resourcePath!, "skills/visualize/SKILL.md"),
                  "utf8",
                );
                return (
                  instructions +
                  `\n\n## Current Yomni artifact directory\n\nFor a new visualization in this run, write the complete fragment using an available authorized file-writing tool to ${directory}/<title>.html. This is a host-authorized local file URI outside the project, including when the selected workspace is SSH. Keep the file:// prefix when calling filesystem tools. Never write visualizations into the project or edit the snapshots directory. For edits use ui_read and its returned sourcePath. Combine related corrections before checking again.\n`
                );
              },
            },
          ],
          "visualize-1",
        ),
      },
      tools: [
        {
          definition: declaredTool(manifest, "ui_publish"),
          isAvailable: (context) => !!context.sessionId,
          execute: async (input, context) => {
            const value = reference.parse(input);
            context.signal.throwIfAborted();
            const snapshot = await store.publish(
              await boundScope(context),
              value,
            );
            return {
              path: snapshot.path,
              sourcePath: snapshot.sourcePath,
              directive: visualizationDirective({
                ...value,
                path: snapshot.path,
              }),
            };
          },
        },
        {
          definition: declaredTool(manifest, "ui_read"),
          isAvailable: (context) => !!context.sessionId,
          execute: async (input, context) => {
            const value = z
              .object({
                path: pathSchema,
                offset: z.number().int().min(0).default(0),
              })
              .strict()
              .parse(input);
            const bound = await boundScope(context);
            const snapshot = await store.read(bound, value.path),
              end = value.offset + 16000;
            const sourcePath = snapshot.inherited
              ? pathToFileURL(
                  join(
                    visualizationSourceDirectory(
                      bound.sourceRoot,
                      context.runId,
                    ),
                    `inherited-${snapshot.path.split(/[\\/]/).pop()}`,
                  ),
                ).href
              : snapshot.sourcePath.startsWith("file://")
                ? snapshot.sourcePath
                : pathToFileURL(snapshot.sourcePath).href;
            return {
              path: snapshot.path,
              sourcePath,
              ...(snapshot.inherited ? { createSource: true } : {}),
              html: snapshot.html.slice(value.offset, end),
              nextOffset: end < snapshot.html.length ? end : null,
              modelContent:
                (snapshot.state as { modelContent?: unknown } | null)
                  ?.modelContent ?? null,
            };
          },
        },
        {
          definition: declaredTool(manifest, "ui_preview"),
          isAvailable: (context) => !!context.sessionId,
          prepare: async (input) => ({
            input,
            preview: input,
            executionTimeoutMs: 15000,
          }),
          execute: async (input, context) => {
            const value = z
              .object({
                path: pathSchema,
                width: z.number().int().min(320).max(1200).default(728),
                appearance: z.enum(["light", "dark"]).default("light"),
                waitMs: z.number().int().min(0).max(500).default(100),
                actions: z
                  .array(
                    z
                      .object({
                        selector: z.string().min(1).max(200),
                        type: z.enum(["input", "click"]),
                        value: z.string().max(1000).optional(),
                      })
                      .strict(),
                  )
                  .max(8)
                  .default([]),
              })
              .strict()
              .parse(input);
            if (!host.sandboxDocuments)
              throw new Error("Sandbox document host unavailable");
            const html = await store.source(
              await boundScope(context),
              value.path,
            );
            const result = await host.sandboxDocuments.preview(
              {
                html: visualizationDocument(
                  html,
                  randomUUID(),
                  null,
                  visualizationTheme(value.appearance),
                  true,
                ),
                width: value.width,
                appearance: value.appearance,
                waitMs: value.waitMs,
                inspect: `(${inspectVisualizationPreview.toString()})()`,
                actions: value.actions.map(
                  (action) =>
                    `(${interactWithVisualization.toString()})(${JSON.stringify(action)})`,
                ),
              },
              context,
            );
            const diagnostics = result.diagnostics as ReturnType<
              typeof inspectVisualizationPreview
            >;
            const warnings = [
              ...diagnostics.warnings,
              ...(diagnostics.horizontalOverflow
                ? ["Content overflows horizontally at this preview width."]
                : []),
            ];
            const errors = [
              ...new Set([...result.errors, ...diagnostics.runtimeErrors]),
            ];
            const actions = result.actions.map((action, index) => ({
              ...value.actions[index]!,
              ...action,
            }));
            return {
              path: value.path,
              width: value.width,
              height: result.height,
              appearance: value.appearance,
              errors,
              warnings,
              diagnostics,
              ...(result.beforeActions
                ? { beforeActions: result.beforeActions, actions }
                : {}),
              clipped: result.height > 2000,
              images: result.images,
              nextStep:
                errors.length || warnings.length || actions.some((x) => x.error)
                  ? "Fix the reported source/layout/action problem and rerun ui_preview."
                  : "Preview completed. After required viewport/theme checks, call ui_publish and include its exact directive in the final reply.",
            };
          },
        },
      ],
    };
  };

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
