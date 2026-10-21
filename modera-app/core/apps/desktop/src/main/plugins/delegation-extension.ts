import type { PluginRuntimeExtension } from "@modera/plugin-host";
import type { DelegationService } from "../services/delegation-service";

export function delegationExtension(
  backend: () => DelegationService | undefined,
): PluginRuntimeExtension {
  return {
    context(entry) {
      if (!entry.source.manifest.permissions.includes("pal.runs.delegate"))
        return {};
      const get = () => {
        entry.controller?.signal.throwIfAborted();
        const service = backend();
        if (!service || !entry.controller)
          throw new Error("Delegation host unavailable");
        return service.api(entry.source.manifest.id, entry.controller.signal);
      };
      return {
        delegation: {
          options: (...args) => get().options!(...args),
          spawn: (...args) => get().spawn(...args),
          list: (...args) => get().list(...args),
          wait: (...args) => get().wait(...args),
          stop: (...args) => get().stop(...args),
        },
      };
    },
  };
}
