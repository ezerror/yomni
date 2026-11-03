import { useMemo } from "react";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useApplicationServices, scopedPlugins, observePluginChanges } from "@anypal/plugin-sdk/application-clients";
import { domainProjectId } from "./app/project-scope";
export function useComposerServices() {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  return useMemo(() => ({
    services,
    scopedComposer: (projectId?: string | null, sessionId?: string) => services.composer.withScope({
      ...(domainProjectId(projectId) ? { projectId: domainProjectId(projectId)! } : {}),
      ...(sessionId ? { sessionId } : {}),
    }),
    scopedPlugins: (projectId?: string | null, sessionId?: string) => scopedPlugins(projectId, sessionId, platform),
    observePluginChanges: (listener: Parameters<typeof observePluginChanges>[0]) => observePluginChanges(listener, platform),
  }), [platform, services]);
}
