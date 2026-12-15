import { ProjectRemovalService } from "./project-removal";
import { ConfigurationLifecycleClient } from "@yomni/plugin-sdk/configuration-lifecycle";
import { join } from "node:path";
import { z } from "zod";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type PluginModule,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
} from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { JsonProjectRepository } from "./json-project-repository";
import { ProjectService } from "./project-service";
import { ProjectClones } from "./project-clones";
import { validProjectDirectoryName } from "../shared/project-input";
import { projectAppearanceSchema } from "../shared/project-appearance";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";

const OWNER = "yomni.app-projects";
const READ = `${OWNER}.read`;
const WRITE = `${OWNER}.write`;
const id = z.string().min(1).max(80);
const path = z.string().min(1).max(4096);
const name = z.string().trim().min(1).max(80);
const target = z.object({ id }).strict();

/** The activation owns construction, bootstrap, data and shutdown of its catalog. */
export const activate: PluginModule["activate"] = async (host) => {
  const resources = host.services?.workspaceResources;
  if (!resources)
    throw new Error("Enable the workspace resource provider to use projects");
  const projects = new ProjectService(
    new JsonProjectRepository(join(host.storagePath, "catalog.json")),
    new WorkspaceResourceClient(resources),
  );
  const removals = new ProjectRemovalService(projects, {
    forgetProject: async (projectId) => {
      let handle = host.services?.configurationLifecycle;
      if (!handle) {
        for (const entry of host.catalog?.list() ?? []) {
          if (!entry.enabled || (!entry.available && !entry.demandable))
            continue;
          const offer = Object.entries(entry.manifest.provides ?? {}).find(
            ([, value]) =>
              value.contract === "yomni.platform.configuration-lifecycle" &&
              value.apiVersion === 1,
          );
          if (offer) {
            handle = await host.selectService?.("configurationLifecycle", {
              provider: entry.manifest.id,
              service: offer[0],
            });
            break;
          }
        }
      }
      if (!handle)
        throw new Error(
          "Enable configuration cleanup to finish removing saved project settings",
        );
      await new ConfigurationLifecycleClient(handle).forget({ projectId });
    },
  });
  const clones = new ProjectClones(host, projects);
  const calls = new Set<Promise<unknown>>();
  let closed = false;
  let closing: Promise<void> | undefined;
  const close = () => {
    closed = true;
    return (closing ??= Promise.all([
      projects.close(),
      Promise.allSettled([...calls]),
    ]).then(() => {}));
  };
  host.lifetime.finalize(async () => {
    // Other domains may still commit cleanup receipts through their retained
    // completion leases. The catalog writer closes only after the graph barrier.
    await Promise.allSettled([...calls]);
    await projects.flush();
  });
  host.lifetime.defer(close);
  await projects.initialize();
  host.signal.throwIfAborted();

  const projectId = (input: unknown, context: ServiceCallContext) => {
    const selected = target.parse(input).id;
    if (context.projectId && context.projectId !== selected)
      throw new Error("Project scope mismatch");
    return selected;
  };
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    async call(input, context) {
      context.signal.throwIfAborted();
      if (closed) throw new Error("Project catalog is closed");
      const pending = Promise.resolve().then(() => call(input, context));
      calls.add(pending);
      try {
        return await pending;
      } finally {
        calls.delete(pending);
      }
    },
  });
  const projection = () => ({
    ...projects.versionedSnapshot(),
    pendingCleanupIds: projects.pendingPluginCleanupIds(),
  });
  const stopReplay = projects.onChanged(() => {
    void removals.replayPending();
  });
  host.lifetime.defer(stopReplay);
  void removals.replayPending();
  return {
    kinds: manifest.declarations.provides
      .kinds as import("@yomni/contracts").PluginKindDefinition[],
    slots: manifest.declarations.provides.slots,
    slotContributions: manifest.declarations.consumes.slots,
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${OWNER}.catalog`]: {
        ...PROJECT_CATALOG_CONTRACT,
        methods: {
          list: method(READ, async () => projects.snapshot()),
          snapshot: method(READ, async () => projection()),
          cloneStatus: method(READ, async (input) =>
            clones.status(target.parse(input).id),
          ),
          get: method(READ, async (input, context) =>
            projects.get(projectId(input, context)),
          ),
          pendingCleanup: method(READ, async () =>
            projects.pendingPluginCleanupIds(),
          ),
          assertLocalDirectory: method(READ, async (input, context) =>
            projects.assertLocalDirectory(projectId(input, context)),
          ),
          openers: method(READ, async (input, context) => {
            const selected = projectId(input, context);
            if (projects.get(selected).source === "ssh") return [];
            return (
              host.services?.openers?.call(
                "list",
                {},
                { projectId: selected, signal: context.signal },
              ) ?? []
            );
          }),
        },
        events: {
          changed: {
            requiredPermissions: [READ],
            subscribe: (emit) => projects.onChanged(() => emit(projection())),
          },
        },
      },
      [`${OWNER}.operations`]: {
        ...PROJECT_OPERATIONS_CONTRACT,
        methods: {
          cloneRepository: method(WRITE, async (input) => {
            const value = z
              .object({
                repository: z
                  .string()
                  .trim()
                  .min(1)
                  .max(4096)
                  .refine((value) => !value.includes("\0")),
                parent: path,
                name: name.refine(validProjectDirectoryName),
                locale: z.string().max(40).optional(),
                appearance: projectAppearanceSchema.optional(),
              })
              .strict()
              .parse(input);
            return clones.start(value, value.locale);
          }),
          cancelClone: method(WRITE, async (input) =>
            clones.cancel(target.parse(input).id),
          ),
          importDirectory: method(WRITE, async (input, context) => {
            const value = z
              .object({
                path,
                displayName: name.optional(),
                appearance: projectAppearanceSchema.optional(),
              })
              .strict()
              .parse(input);
            return projects.importDirectory(
              value.path,
              value.displayName,
              context.signal,
              value.appearance,
            );
          }),
          createDirectory: method(WRITE, async (input, context) => {
            const value = z
              .object({
                parent: path,
                name,
                appearance: projectAppearanceSchema.optional(),
              })
              .strict()
              .parse(input);
            return projects.createDirectory(
              value.parent,
              value.name,
              context.signal,
              value.appearance,
            );
          }),
          select: method(WRITE, async (input, context) =>
            projects.select(projectId(input, context), context.signal),
          ),
          rename: method(WRITE, async (input, context) => {
            const value = z.object({ id, name }).strict().parse(input);
            await projects.rename(
              projectId({ id: value.id }, context),
              value.name,
              context.signal,
            );
          }),
          update: method(WRITE, async (input, context) => {
            const value = z
              .object({
                id,
                patch: z
                  .object({
                    name: name.optional(),
                    appearance: projectAppearanceSchema.optional(),
                    path: path.optional(),
                  })
                  .strict(),
              })
              .strict()
              .parse(input);
            await projects.updateDetails(
              projectId({ id: value.id }, context),
              value.patch,
              context.signal,
            );
          }),
          relocate: method(WRITE, async (input, context) => {
            const value = z.object({ id, path }).strict().parse(input);
            await projects.relocate(
              projectId({ id: value.id }, context),
              value.path,
              context.signal,
            );
          }),
          // Cross-domain cancellation and cleanup belongs to an upper workflow.
          // This service only commits the catalog's own record/journal changes.
          remove: method(WRITE, async (input, context) =>
            removals.remove(projectId(input, context)),
          ),
          removeForCleanup: method(WRITE, async (input, context) =>
            projects.removeForPluginCleanup(projectId(input, context)),
          ),
          acknowledgeCleanup: method(WRITE, async (input) =>
            projects.markPluginCleanupDone(target.parse(input).id),
          ),
          openWith: method(WRITE, async (input, context) => {
            const value = z.object({ id, opener: id }).strict().parse(input);
            const project = projects.get(projectId({ id: value.id }, context));
            if (project.source === "ssh")
              throw new Error("Open remote projects in Yomni's file panel");
            await projects.assertLocalDirectory(project.id);
            const openers = host.services?.openers;
            if (
              !openers ||
              !(await openers.call(
                "open",
                { id: value.opener, path: project.path },
                { projectId: project.id, signal: context.signal },
              ))
            )
              throw new Error(
                "Editor unavailable; enable an editor provider and retry",
              );
          }),
          reveal: method(WRITE, async (input, context) => {
            const project = projects.get(projectId(input, context));
            if (project.source === "ssh")
              throw new Error(
                "Remote directories cannot be opened in the local file manager",
              );
            await projects.assertLocalDirectory(project.id);
            const shell = host.services?.shell;
            if (!shell)
              throw new Error(
                "System file manager unavailable; enable the desktop platform provider and retry",
              );
            const error = await shell.call(
              "openPath",
              { path: project.path },
              { signal: context.signal },
            );
            if (error)
              throw new Error(
                "The directory could not be opened; check that it still exists and retry",
              );
          }),
        },
      },
    },
  };
};
