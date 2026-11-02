import { workbenchServices } from "../services";

export const WORKBENCH_OWNER = "pal.app-shell";
export type CloseBehavior = "ask" | "hide" | "exit";

export async function closeBehavior(): Promise<CloseBehavior> {
  const { values } = await workbenchServices().plugins.config({
    id: WORKBENCH_OWNER,
  });
  return values.closeBehavior === "hide" || values.closeBehavior === "exit"
    ? values.closeBehavior
    : "ask";
}

export async function saveCloseBehavior(value: CloseBehavior): Promise<void> {
  const config = await workbenchServices().plugins.config({
    id: WORKBENCH_OWNER,
  });
  await workbenchServices().plugins.saveConfig({
    id: WORKBENCH_OWNER,
    revision: config.revision,
    overrides: { ...config.overrides, closeBehavior: value },
  });
}
