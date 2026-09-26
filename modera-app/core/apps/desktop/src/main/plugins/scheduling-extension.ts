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
          throw new Error("Scheduling capability unavailable");
        const api = backend();
        if (!api) throw new Error("Run host unavailable");
        return api;
      }
      return {
        scheduling: {
          inspect: (target, runId) =>
            check(target.projectId).inspect(target, runId),
          capture: (context) => check(context.projectId).capture(context),
          start: (target, prompt, signal) =>
            check(target.projectId).start(
              target,
              prompt,
              AbortSignal.any([signal, entry.controller!.signal]),
            ),
        },
      };
    },
  };
}
