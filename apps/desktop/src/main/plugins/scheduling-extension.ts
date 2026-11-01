import type { PluginSchedulingApi } from "@anypal/contracts";
import type { AgentPluginCapabilities } from "@anypal/contracts/agent";
import type {
  PluginRuntimeExtension,
  PluginRuntimeEntry,
} from "@anypal/plugin-host";
import type { ScheduledRunHostApi } from "../services/scheduled-run-host";

/** Host authority only. The consumer owns its schedule rules, clock and storage. */
export function schedulingExtension(
  available: (owner: string, projectId: string) => boolean,
  resourceSignal: (owner: string, projectId: string) => AbortSignal,
  getHost: () => ScheduledRunHostApi | undefined,
): Omit<PluginRuntimeExtension, "context"> & {
  context(entry: PluginRuntimeEntry): AgentPluginCapabilities;
} {
  return {
    context(entry): AgentPluginCapabilities {
      if (!entry.source.manifest.permissions.includes("pal.runs.schedule"))
        return {};
      const owner = entry.source.manifest.id;
      const activation = entry.controller!.signal;
      const authorize = (projectId: string) => {
        activation.throwIfAborted();
        if (!available(owner, projectId))
          throw new Error("Scheduling unavailable for this project");
        const host = getHost();
        if (!host) throw new Error("Scheduling host unavailable");
        return host;
      };
      const scope = (target: {
        projectId: string;
        authorizationProjectId?: string | undefined;
      }) =>
        target.projectId === "independent"
          ? (target.authorizationProjectId ?? target.projectId)
          : target.projectId;
      const scheduling: PluginSchedulingApi = {
        options: (projectId) => authorize(projectId).options!(projectId),
        target: (projectId, sessionId, selection, authorizationProjectId) =>
          authorize(scope({ projectId, authorizationProjectId })).target!(
            projectId,
            sessionId,
            selection,
            authorizationProjectId,
          ),
        prepare: (target, title, fresh, source) =>
          authorize(scope(target)).prepare!(target, title, fresh, {
            ...(source ?? { taskId: "", workbenchId: "" }),
            owner,
          }),
        inspect: (target, runId) =>
          authorize(scope(target)).inspect(target, runId, owner),
        capture: (context) =>
          authorize(context.projectId ?? "").capture(context),
        stop: (target, runId) =>
          authorize(scope(target)).stop!(owner, target, runId),
        result: (target, runId) =>
          authorize(scope(target)).result!(owner, target, runId),
        snapshot: (target, runId) =>
          authorize(scope(target)).snapshot!(owner, target, runId),
        start: (target, prompt, signal, options) => {
          const projectId = scope(target);
          if (
            options?.executor &&
            !entry.source.manifest.permissions.includes("pal.runs.delegate")
          )
            throw new Error("Selecting an executor requires pal.runs.delegate");
          return authorize(projectId).start(
            owner,
            target,
            prompt,
            AbortSignal.any([
              signal,
              activation,
              resourceSignal(owner, projectId),
            ]),
            options,
          );
        },
      };
      return { scheduling };
    },
  };
}
