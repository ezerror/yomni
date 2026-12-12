import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { STORAGE_PROVIDER_CONTRACT } from "@yomni/contracts/storage-usage";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
} from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import {
  WORKSPACE_RESOURCES_CONTRACT,
  WORKSPACE_LEASES_CONTRACT,
  WORKSPACE_REMOVALS_CONTRACT,
} from "@yomni/contracts/workspace-resources";
import { WorkspaceResources } from "./resources";
import { WorkspaceStore } from "./store";
import { ConversationFolders } from "./conversation-folders";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { CONVERSATION_FOLDERS_CONTRACT, CONVERSATION_FOLDERS_READ, CONVERSATION_FOLDERS_MANAGE } from "@yomni/contracts/workspace-resources";

const OWNER = "yomni.workspace-resources";
const MANAGE = `${OWNER}.manage`;
const USE = `${OWNER}.use`;
const empty = z.object({}).strict();
const target = z.object({ resource: z.string().uuid() }).strict();
const label = z.string().trim().min(1).max(160).optional();

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const preference = join(host.storagePath, "default-directory.json");
  const saved = await readFile(preference, "utf8")
    .then((text) =>
      z
        .object({ path: z.string().min(1) })
        .strict()
        .parse(JSON.parse(text)),
    )
    .catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  const configured = saved?.path ?? (await host.config?.read())?.values.root;
  const root =
    typeof configured === "string" && configured.trim()
      ? configured
      : join(host.storagePath, "workspaces");
  const resources = new WorkspaceResources(
    new WorkspaceStore(join(host.storagePath, "resources.json")),
    root,
    host.lifetime,
  );
  host.lifetime.finalize(() => resources.flush());
  host.lifetime.defer(() => resources.close());
  await resources.initialize();
  const folders = new ConversationFolders(join(host.storagePath,"conversation-folders"),resources);
  host.signal.throwIfAborted();
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    async call(input, context) {
      context.signal.throwIfAborted();
      return call(input, context);
    },
  });
  return agentSupportContributions(host, {
    sessionDeleted: (event,signal) => folders.forget({...event,signal}),
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ["yomni.workspace-resources.conversation-folders"]: {
        ...CONVERSATION_FOLDERS_CONTRACT,
        methods: {
          list: method(CONVERSATION_FOLDERS_READ,(input,scope) => {empty.parse(input);return folders.list(scope);}),
          add: method(CONVERSATION_FOLDERS_MANAGE,(input,scope) => {
            const {resourceId,displayName}=z.object({resourceId:z.string().uuid(),displayName:label}).strict().parse(input);
            return folders.update(scope,resourceId,true,displayName);
          }),
          remove: method(CONVERSATION_FOLDERS_MANAGE,(input,scope) => folders.update(scope,z.object({resourceId:z.string().uuid()}).strict().parse(input).resourceId,false)),
        },
      },
      "yomni.workspace-resources.storage": {
        ...STORAGE_PROVIDER_CONTRACT,
        methods: {
          list: method("yomni.native-storage.read", async (input) => {
            empty.parse(input);
            return [
              {
                id: "default",
                title: "Default conversation directory",
                locales: { zh: "默认会话目录" },
                kind: "directory",
                path: resources.defaultDirectory(),
                configurable: true,
                consequence:
                  "Only new conversations use this directory. Existing workspaces stay in their current locations.",
                consequenceLocales: {
                  zh: "仅新会话使用此目录，现有工作区仍保留在原位置。",
                },
              },
            ];
          }),
          configure: method(
            "yomni.native-storage.manage",
            async (input, context) => {
              const value = z
                .object({
                  id: z.literal("default"),
                  path: z.string().min(1).max(4096).nullable(),
                })
                .strict()
                .parse(input);
              await resources.setDefaultDirectory(
                value.path ?? join(host.storagePath, "workspaces"),
                async (path) => {
                  const temporary = preference + "." + randomUUID() + ".tmp";
                  await writeFile(temporary, JSON.stringify({ path }), {
                    flag: "wx",
                  });
                  await rename(temporary, preference);
                },
                context.signal,
              );
            },
          ),
        },
      },
      [`${OWNER}.resources`]: {
        ...WORKSPACE_RESOURCES_CONTRACT,
        methods: {
          list: method(MANAGE, async (input) => {
            empty.parse(input);
            return resources.list();
          }),
          snapshot: method(MANAGE, async (input) => {
            empty.parse(input);
            return resources.snapshot();
          }),
          register: method(MANAGE, async (input, context) => {
            const value = z
              .object({ path: z.string().min(1).max(4096), label })
              .strict()
              .parse(input);
            return resources.register(value.path, value.label, context.signal);
          }),
          allocate: method(MANAGE, async (input, context) => {
            const value = z.object({ label }).strict().parse(input);
            return resources.allocate(value.label, context.signal);
          }),
          create: method(MANAGE, async (input, context) => {
            const value = z
              .object({
                parent: z.string().min(1).max(4096),
                name: z.string().min(1).max(160),
                label,
              })
              .strict()
              .parse(input);
            return resources.create(
              value.parent,
              value.name,
              value.label,
              context.signal,
            );
          }),
          resolve: method(MANAGE, async (input, context) =>
            resources.resolve(target.parse(input).resource, context.signal),
          ),
          busy: method(MANAGE, async (input) =>
            resources.busy(target.parse(input).resource),
          ),
          remove: method(MANAGE, async (input, context) =>
            resources.remove(target.parse(input).resource, context.signal),
          ),
        },
        events: {
          changed: {
            requiredPermissions: [MANAGE],
            subscribe: (emit) => resources.onChanged(emit),
          },
        },
      },
      [`${OWNER}.leases`]: {
        ...WORKSPACE_LEASES_CONTRACT,
        methods: {
          acquire: method(USE, async (input, context) =>
            resources.acquire(target.parse(input).resource, context),
          ),
        },
      },
      [`${OWNER}.removals`]: {
        ...WORKSPACE_REMOVALS_CONTRACT,
        methods: {
          reserveRemoval: method(MANAGE, async (input, context) =>
            resources.reserveRemoval(target.parse(input).resource, context),
          ),
        },
      },
    },
  });
};
