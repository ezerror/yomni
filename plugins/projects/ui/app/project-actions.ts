import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";

export async function relocateProject(
  platform: ApplicationPlatform,
  id: string,
): Promise<boolean> {
  const path = (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
  if (!path) return false;
  await applicationServices(platform).projects.relocate(id, path);
  return true;
}
