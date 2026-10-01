import type { PluginSchedulingApi } from "@modera/contracts";
import type { PluginRuntimeExtension } from "@modera/plugin-host";

export function schedulingExtension(
  available: (owner: string, projectId?: string) => boolean,
  backend: () => PluginSchedulingApi | undefined,
): PluginRuntimeExtension {
  return {
    context(entry) {
      if (!entry.source.manifest.permissions.includes("runs.schedule"))
        return {};
      function check(projectId?: string) {
        entry.controller?.signal.throwIfAborted();
        if (!available(entry.source.manifest.id, projectId))
          throw new Error("此空间尚未启用定时任务插件，请在插件设置中启用，或选择已启用的项目。");
        const api = backend();
        if (!api) throw new Error("Run host unavailable");
        return api;
      }
      // A project-only grant may create an independent execution directory, but may
      // never be used to cross into another project's files or override its disablement.
      const authorizationScope = (target: import("@modera/contracts").ScheduledRunTarget) =>
        target.projectId === "independent" ? target.authorizationProjectId ?? target.projectId : target.projectId;
      return {
        scheduling: {
          prepare: (target, title, fresh, source) => {
            const api = check(authorizationScope(target));
            if (!api.prepare) throw new Error("Independent schedule execution unavailable");
            return api.prepare(target, title, fresh, source ? { ...source, owner: entry.source.manifest.id } : undefined);
          },
          options: (projectId) => {
            const api = check(projectId);
            if (!api.options) throw new Error("Schedule editor unavailable");
            return api.options(projectId);
          },
          target: (projectId, sessionId, selection, authorizationProjectId) => {
            const api = check(projectId === "independent" ? authorizationProjectId ?? projectId : projectId);
            if (!api.target) throw new Error("Schedule editor unavailable");
            return api.target(projectId, sessionId, selection, projectId === "independent" ? authorizationProjectId : undefined);
          },
          inspect: (target, runId) =>
            check(authorizationScope(target)).inspect(target, runId),
          capture: (context) => check(context.projectId).capture(context),
          start: (target, prompt, signal) =>
            check(authorizationScope(target)).start(
              target,
              prompt,
              AbortSignal.any([signal, entry.controller!.signal]),
            ),
        },
      };
    },
  };
}
