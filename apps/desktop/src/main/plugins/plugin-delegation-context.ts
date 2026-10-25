import type { PluginDelegationApi } from "@anypal/contracts";
import type { DelegationService } from "../services/delegation-service";

/** Activation may precede run-host setup; every call retains its original activation lifetime. */
export function delegationContext(
  service: () => DelegationService | undefined,
  owner: string,
  lifetime: AbortSignal,
): PluginDelegationApi {
  const api = () => {
    lifetime.throwIfAborted();
    const host = service();
    if (!host) throw new Error("Delegation host unavailable");
    return host.api(owner, lifetime);
  };
  return {
    options: (projectId) => api().options!(projectId),
    roles: (context) => api().roles!(context),
    spawn: (context, definition, task) =>
      api().spawn(context, definition, task),
    list: (context) => api().list(context),
    wait: (context, ids, timeoutMs) => api().wait(context, ids, timeoutMs),
    stop: (context, id) => api().stop(context, id),
  };
}
