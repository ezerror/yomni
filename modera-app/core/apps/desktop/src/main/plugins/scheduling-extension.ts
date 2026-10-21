import type { PluginSchedulingApi } from "@modera/contracts";
import type { PluginRuntimeExtension } from "@modera/plugin-host";

/** Owner is supplied by the extension, never by a plugin or its frontend. */
export type PluginSchedulingHostApi = Omit<
  PluginSchedulingApi,
  | "startRole"
  | "continueRole"
  | "stop"
  | "result"
  | "snapshot"
  | "inspect"
  | "workspace"
  | "archiveWorkspace"
  | "workspaceStatus"
  | "createWorkspaceBranch"
> & {
  workspace?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
  ): Promise<import("@modera/contracts").ScheduledTaskWorkspace | undefined>;
  archiveWorkspace?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
  ): Promise<{ branch?: string }>;
  workspaceStatus?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
  ): ReturnType<NonNullable<PluginSchedulingApi["workspaceStatus"]>>;
  createWorkspaceBranch?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
    name: string,
  ): Promise<import("@modera/contracts").ScheduledTaskWorkspace>;
  snapshot?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["snapshot"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["snapshot"]>>;
  startRole?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["startRole"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["startRole"]>>;
  continueRole?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["continueRole"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["continueRole"]>>;
  stop?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["stop"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["stop"]>>;
  result?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["result"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["result"]>>;
  inspect(
    target: import("@modera/contracts").ScheduledRunTarget,
    runId?: string,
    owner?: string,
  ): ReturnType<PluginSchedulingApi["inspect"]>;
};

export function schedulingExtension(
  available: (owner: string, projectId?: string) => boolean,
  backend: () => PluginSchedulingHostApi | undefined,
): PluginRuntimeExtension {
  return {
    context(entry) {
      if (!entry.source.manifest.permissions.includes("pal.runs.schedule"))
        return {};
      function check(projectId?: string) {
        entry.controller?.signal.throwIfAborted();
        if (!available(entry.source.manifest.id, projectId))
          throw new Error(
            "此空间尚未启用定时任务插件，请在插件设置中启用，或选择已启用的项目。",
          );
        const api = backend();
        if (!api) throw new Error("Run host unavailable");
        return api;
      }
      // A project-only grant may create an independent execution directory, but may
      // never be used to cross into another project's files or override its disablement.
      const authorizationScope = (
        target: import("@modera/contracts").ScheduledRunTarget,
      ) =>
        target.projectId === "independent"
          ? (target.authorizationProjectId ?? target.projectId)
          : target.projectId;
      const capabilities = backend();
      return {
        scheduling: {
          prepare: (target, title, fresh, source) => {
            if (
              source?.conversationMode !== undefined &&
              source.conversationMode !== "native"
            )
              throw new Error("Invalid task conversation mode");
            if (
              source?.workspace !== undefined &&
              source.workspace !== "git-worktree"
            )
              throw new Error(
                "Plugins may request isolation but cannot supply a workspace path",
              );
            const api = check(authorizationScope(target));
            if (!api.prepare)
              throw new Error("Independent schedule execution unavailable");
            return api.prepare(
              target,
              title,
              fresh,
              source
                ? { ...source, owner: entry.source.manifest.id }
                : undefined,
            );
          },
          ...(!capabilities || capabilities.workspace
            ? {
                workspace: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.workspace)
                    throw new Error("Task workspace inspection unavailable");
                  return api.workspace(entry.source.manifest.id, target);
                },
              }
            : {}),
          ...(!capabilities || capabilities.archiveWorkspace
            ? {
                archiveWorkspace: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.archiveWorkspace)
                    throw new Error("Task workspace archive unavailable");
                  return api.archiveWorkspace(entry.source.manifest.id, target);
                },
              }
            : {}),
          workspaceStatus: (target) => {
            const api = check(authorizationScope(target));
            if (!api.workspaceStatus)
              throw new Error("Task workspace inspection unavailable");
            return api.workspaceStatus(entry.source.manifest.id, target);
          },
          createWorkspaceBranch: (target, name) => {
            const api = check(authorizationScope(target));
            if (!api.createWorkspaceBranch)
              throw new Error("Task workspace branch creation unavailable");
            return api.createWorkspaceBranch(
              entry.source.manifest.id,
              target,
              name,
            );
          },
          options: (projectId) => {
            const api = check(projectId);
            if (!api.options) throw new Error("Schedule editor unavailable");
            return api.options(projectId);
          },
          target: (projectId, sessionId, selection, authorizationProjectId) => {
            const api = check(
              projectId === "independent"
                ? (authorizationProjectId ?? projectId)
                : projectId,
            );
            if (!api.target) throw new Error("Schedule editor unavailable");
            return api.target(
              projectId,
              sessionId,
              selection,
              projectId === "independent" ? authorizationProjectId : undefined,
            );
          },
          inspect: (target, runId) =>
            check(authorizationScope(target)).inspect(
              target,
              runId,
              entry.source.manifest.id,
            ),
          capture: (context) => check(context.projectId).capture(context),
          start: (target, prompt, signal) =>
            check(authorizationScope(target)).start(
              target,
              prompt,
              AbortSignal.any([signal, entry.controller!.signal]),
            ),
          ...(!capabilities || capabilities.startRole
            ? {
                startRole: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                  role: import("@modera/contracts").DelegateDefinition,
                  prompt: string,
                  signal: AbortSignal,
                  options?: import("@modera/contracts").ScheduledRoleOptions,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.startRole)
                    throw new Error("Independent role execution unavailable");
                  return api.startRole(
                    entry.source.manifest.id,
                    target,
                    role,
                    prompt,
                    AbortSignal.any([signal, entry.controller!.signal]),
                    options,
                  );
                },
              }
            : {}),
          ...(!capabilities || capabilities.continueRole
            ? {
                continueRole: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                  previousRunId: string,
                  prompt: string,
                  signal: AbortSignal,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.continueRole)
                    throw new Error("Role continuation unavailable");
                  return api.continueRole(
                    entry.source.manifest.id,
                    target,
                    previousRunId,
                    prompt,
                    AbortSignal.any([signal, entry.controller!.signal]),
                  );
                },
              }
            : {}),
          ...(!capabilities || capabilities.stop
            ? {
                stop: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                  runId: string,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.stop)
                    throw new Error("Scheduled run stopping unavailable");
                  return api.stop(entry.source.manifest.id, target, runId);
                },
              }
            : {}),
          ...(!capabilities || capabilities.result
            ? {
                result: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                  runId: string,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.result)
                    throw new Error("Scheduled run results unavailable");
                  return api.result(entry.source.manifest.id, target, runId);
                },
              }
            : {}),
          ...(entry.source.manifest.permissions.includes("pal.runs.observe") &&
          (!capabilities || capabilities.snapshot)
            ? {
                snapshot: (
                  target: import("@modera/contracts").ScheduledRunTarget,
                  runId: string,
                ) => {
                  const api = check(authorizationScope(target));
                  if (!api.snapshot)
                    throw new Error("Scheduled run snapshots unavailable");
                  return api.snapshot(entry.source.manifest.id, target, runId);
                },
              }
            : {}),
        },
      };
    },
  };
}
