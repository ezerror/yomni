import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
export const readThemeCatalog = (
  platform: ApplicationPlatform,
  projectId?: string | null,
) => scopedPlugins(projectId, undefined, platform).select({ declares: "theme" });
