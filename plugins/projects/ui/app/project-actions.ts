import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import { applicationServices } from "@anypal/plugin-sdk/application-clients";

export async function importProjectDirectory(
  platform: ApplicationPlatform,
): Promise<void> {
  const path = (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
  if (path) await applicationServices(platform).projects.importDirectory(path);
}

export async function createProjectDirectory(
  platform: ApplicationPlatform,
  name: string,
): Promise<void> {
  const parent = (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
  if (parent)
    await applicationServices(platform).projects.createDirectory(parent, name);
}

export async function relocateProject(
  platform: ApplicationPlatform,
  id: string,
): Promise<boolean> {
  const path = (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
  if (!path) return false;
  await applicationServices(platform).projects.relocate(id, path);
  return true;
}
