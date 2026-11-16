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

const OWNER = "yomni.workspace-resources";
const MANAGE = `${OWNER}.manage`;
const USE = `${OWNER}.use`;
const empty = z.object({}).strict();
const target = z.object({ resource: z.string().uuid() }).strict();
const label = z.string().trim().min(1).max(160).optional();

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const configured = (await host.config?.read())?.values.root;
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
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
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
  };
};
