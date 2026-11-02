import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { workbenchServices } from "../services";

export async function importProjectDirectory(): Promise<void> {
  const path = (
    await applicationPlatform().dialogs.pickPaths({ kind: "directory" })
  )[0];
  if (path) await workbenchServices().projects.importDirectory(path);
}

export async function createProjectDirectory(name: string): Promise<void> {
  const parent = (
    await applicationPlatform().dialogs.pickPaths({ kind: "directory" })
  )[0];
  if (parent) await workbenchServices().projects.createDirectory(parent, name);
}

export async function relocateProject(id: string): Promise<boolean> {
  const path = (
    await applicationPlatform().dialogs.pickPaths({ kind: "directory" })
  )[0];
  if (!path) return false;
  await workbenchServices().projects.relocate(id, path);
  return true;
}
