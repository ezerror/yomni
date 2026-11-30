import { AsyncResource } from "node:async_hooks";
import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import { WORKTREE_RESOURCES_CONTRACT } from "@yomni/contracts/worktrees";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { WorktreesOwner } from "./owner";
import { WorktreeStore } from "./store";
import type { ProjectWorktreeRoots } from "./project-worktree-root";
import manifest from "../yomni-manifest.json";

const id = z.string().uuid(),
  empty = z.object({}).strict(),
  target = z.object({ id }).strict();
const allocate = z
  .object({
    repositoryResource: id,
    key: z.string().min(1).max(500),
    checkout: z.enum(["branch", "detached"]),
    baseCommit: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/i)
      .optional(),
    baseBranch: z.string().min(1).max(200).optional(),
    includeLocalChanges: z.boolean().optional(),
  })
  .strict();
const read = ["yomni.worktrees.read", "yomni.fs.read", "yomni.process.spawn"],
  write = [
    "yomni.worktrees.manage",
    "yomni.fs.read",
    "yomni.fs.write",
    "yomni.process.spawn",
  ];
export async function activateResourceOwner(
  host: Parameters<PluginModule["activate"]>[0],
  roots?: ProjectWorktreeRoots,
) {
  const handles = host.services;
  if (!handles?.resources || !handles.leases || !handles.removals)
    throw new Error(
      "Enable and connect workspace resources before using Git worktrees",
    );
  const owner = new WorktreesOwner(
    new WorktreeStore(join(host.storagePath, "worktrees.json")),
    join(host.storagePath, "worktrees"),
    {
      resources: handles.resources,
      leases: handles.leases,
      removals: handles.removals,
    },
    roots?.forWorkspace.bind(roots),
  );
  await owner.initialize();
  host.signal.throwIfAborted();
  const pending = new Set<Promise<unknown>>();
  const owned = AsyncResource.bind(<T>(action: () => T) => action()) as <T>(
    action: () => T,
  ) => T;
  const method = (
    permissions: readonly string[],
    call: PluginServiceMethod["call"],
    readOnly = false,
  ): PluginServiceMethod => ({
    requiredPermissions: permissions,
    call: async (input, context) => {
      host.signal.throwIfAborted();
      assertServiceCallPermissions(context, permissions, { readOnly });
      const work = owned(async () => {
        context.signal.throwIfAborted();
        return call(input, context);
      });
      pending.add(work);
      try {
        return await work;
      } finally {
        pending.delete(work);
      }
    },
  });
  const close = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
    await owner.close();
  };
  host.lifetime.finalize(close);
  host.lifetime.defer(close);
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.worktrees.resources": {
        ...WORKTREE_RESOURCES_CONTRACT,
        methods: {
          available: method(
            read,
            async (input, context) =>
              owner.available(
                z.object({ repositoryResource: id }).strict().parse(input)
                  .repositoryResource,
                context,
              ),
            true,
          ),
          allocate: method(write, async (input, context) => {
            const value = allocate.parse(input);
            return owner.allocate(
              {
                repositoryResource: value.repositoryResource,
                key: value.key,
                checkout: value.checkout,
                ...(value.baseCommit ? { baseCommit: value.baseCommit } : {}),
                ...(value.baseBranch ? { baseBranch: value.baseBranch } : {}),
                ...(value.includeLocalChanges !== undefined
                  ? { includeLocalChanges: value.includeLocalChanges }
                  : {}),
              },
              context,
            );
          }),
          get: method(
            read,
            async (input, context) =>
              owner.get(target.parse(input).id, context),
            true,
          ),
          inspect: method(
            read,
            async (input, context) =>
              owner.inspect(target.parse(input).id, context),
            true,
          ),
          createBranch: method(write, async (input, context) => {
            const value = target
              .extend({ name: z.string().min(1).max(200) })
              .strict()
              .parse(input);
            return owner.createBranch(value.id, value.name, context);
          }),
          archive: method(write, async (input, context) =>
            owner.archive(target.parse(input).id, context),
          ),
        },
      },
    },
  };
}
