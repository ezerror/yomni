import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import { scopedPlugins } from "@anypal/plugin-sdk/application-clients";
export const readPluginCatalog = (
  platform: ApplicationPlatform,
  projectId?: string | null,
  sessionId?: string,
  options?: { refresh?: boolean },
) => scopedPlugins(projectId, sessionId, platform).list(options);
