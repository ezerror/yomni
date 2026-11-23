import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import type {
  PluginContext,
  PluginContributions,
  ToolContext,
  ToolContribution,
} from "@yomni/contracts";
import { PluginCatalogClient } from "@yomni/plugin-sdk/plugin-catalog";
import {
  createSkillSource,
  createDirectorySkillResources,
} from "@yomni/plugin-sdk/skill-source";
import { pluginTemplate } from "./plugin-template";
import { developmentReference } from "./development-reference";
import manifest from "../yomni-manifest.json";

const modeGuidance =
  "The user selected Create plugin mode. Read the yomni-plugin-development skill, then plugin_develop action reference section guides id guides/quick-reference.md. Follow its task routes into the handbook, complete source-map examples and exact public types; confirm live slots/services/events/permissions before using an API. Read only relevant pages, following nextOffset when present. Deliver a working installed and enabled plugin, then verify it. Choose frontend runtime for a panel consuming clone services; choose node for backend tools/services. Continue updating the same plugin ID and retain its previous revision. Do not stop at code snippets or a standalone HTML file.";

export async function pluginCreator(
  host: PluginContext,
): Promise<PluginContributions> {
  const modesPath = join(host.storagePath, "creator-modes.json");
  const reference = developmentReference(host.resourcePath ?? "");
  let modes: Record<string, boolean> = {};
  try {
    modes = JSON.parse(await readFile(modesPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let saving = Promise.resolve();
  const key = (context: { projectId?: string; sessionId?: string }) =>
    context.projectId || "independent";
  const client = (context: ToolContext) => {
    if (!host.services?.pluginCatalog || !host.services.pluginManagement)
      throw new Error("Enable the plugin platform before creating a plugin");
    return new PluginCatalogClient(
      {
        catalog: host.services.pluginCatalog,
        management: host.services.pluginManagement,
      },
      context,
    );
  };
  const definition = manifest.tools[0]!;
  const tool: ToolContribution = {
    definition: definition as import("@yomni/contracts").ToolDefinition,
    async prepare(raw) {
      const input = raw as Record<string, unknown>;
      if (input.action !== "install") return { input, preview: null };
      if (
        !input.sources ||
        typeof input.sources !== "object" ||
        Array.isArray(input.sources)
      )
        throw new Error(
          "Supply the complete plugin source files before installing",
        );
      const sources = input.sources as Record<string, string>;
      const pkg = JSON.parse(sources["package.json"] ?? "null");
      if (typeof pkg?.yomni?.manifest !== "string")
        throw new Error(
          "Include package.json with the plugin declaration path",
        );
      const declaration = JSON.parse(
        sources[pkg.yomni.manifest.replace(/^\.\//, "")] ?? "null",
      );
      if (!declaration)
        throw new Error("Include the plugin declaration in the source files");
      return {
        input,
        preview: {
          title: declaration?.title,
          operation: "Install and enable plugin",
          permissions: declaration?.permissions ?? [],
        },
        executionTimeoutMs: 300000,
      };
    },
    async execute(raw, context) {
      const input = raw as Record<string, unknown>;
      const plugins = client(context);
      switch (input.action) {
        case "reference":
          return reference.query(input, () => plugins.development());
        case "install": {
          const revision = await plugins.prepareRevision({
            sources: input.sources as Record<string, string>,
            ...(typeof input.parent === "string"
              ? { parent: input.parent }
              : {}),
          });
          if (revision.status !== "validated") return revision;
          return plugins.deployRevision({ id: revision.id, open: true });
        }
        case "template":
          if (input.kind !== "frontend" && input.kind !== "node")
            throw new Error("Choose frontend or node runtime");
          if (typeof input.id !== "string" || typeof input.title !== "string")
            throw new Error("Supply a plugin ID and title");
          return pluginTemplate(input.kind, input.id, input.title);
        case "read":
          return plugins.readRevision({ id: String(input.revisionId) });
        case "revisions":
          return plugins.revisions({ id: String(input.id) });
        case "inspect": {
          const [catalog, commands, ui] = await Promise.all([
            plugins.list(),
            plugins.commands(),
            plugins.ui(),
          ]);
          return {
            plugins: catalog.plugins
              .filter((item) => !input.id || item.manifest.id === input.id)
              .map((item) => ({
                ...(input.id
                  ? { manifest: item.manifest }
                  : {
                      id: item.manifest.id,
                      name: item.manifest.name,
                      provides: item.manifest.provides,
                    }),
                enabled: item.enabled,
                state: item.state,
                revisionId: item.revisionId,
              })),
            commands: commands.map((command) => ({
              id: command.id,
              title: command.title,
            })),
            ui: ui.map((item) => ({
              id: item.id,
              owner: item.owner,
              slot: item.slot,
            })),
          };
        }
        default:
          throw new Error(
            "Choose reference, inspect, template, read, revisions or install",
          );
      }
    },
  };
  return {
    tools: [tool],
    services: {
      [`${host.pluginId}.skill-source`]: createSkillSource(
        host,
        [
          {
            ...manifest.skills[0]!,
            ...createDirectorySkillResources(() =>
              join(host.resourcePath!, "skills/plugin-development"),
            ),
            read: async () =>
              readFile(
                join(host.resourcePath!, "skills/plugin-development/SKILL.md"),
                "utf8",
              ),
          },
        ],
        // The packaged content hash invalidates stale skill resource references after updates.
        host.resourcePath
          ? await reference.revision()
          : "plugin-development-unpackaged",
      ),
    },
    ui: [
      {
        id: `${host.pluginId}.create`,
        slot: "yomni.conversation.before-composer",
        scope: "project",
        composerMode: {
          title: "Create plugin",
          icon: "blocks",
          description: "Build and install a plugin",
          alias: "create-plugin",
          action: "toggle",
          locales: {
            "zh-CN": { title: "创作插件", description: "生成并安装插件" },
          },
        },
        requiredPermissions: ["yomni.storage.read", "yomni.storage.write"],
        actions: ["toggle"],
        render: async (_request, context) => ({
          title: "Create plugin",
          children: [],
          data: { enabled: !!modes[key(context)] },
          live: true,
        }),
        async act(_input, context) {
          modes = { ...modes, [key(context)]: !modes[key(context)] };
          const content = JSON.stringify(modes);
          saving = saving
            .catch(() => {})
            .then(async () => {
              await mkdir(host.storagePath, { recursive: true });
              await writeFile(`${modesPath}.pending`, content);
              await rename(`${modesPath}.pending`, modesPath);
            });
          await saving;
        },
      },
    ],
    promptSections: [
      {
        id: `${host.pluginId}.creator-mode`,
        provide: async (request) =>
          modes[key(request)] ? modeGuidance : undefined,
      },
    ],
  };
}
