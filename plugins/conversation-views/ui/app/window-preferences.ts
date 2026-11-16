import { applicationServices } from "@yomni/plugin-sdk/application-clients";

export const WINDOW_PREFERENCES_OWNER = "yomni.app-conversations";
export type CloseBehavior = "ask" | "hide" | "exit";

export async function closeBehavior(): Promise<CloseBehavior> {
  const { values } = await applicationServices().plugins.config({
    id: WINDOW_PREFERENCES_OWNER,
  });
  return values.closeBehavior === "hide" || values.closeBehavior === "exit"
    ? values.closeBehavior
    : "ask";
}

export async function saveCloseBehavior(value: CloseBehavior): Promise<void> {
  const config = await applicationServices().plugins.config({
    id: WINDOW_PREFERENCES_OWNER,
  });
  await applicationServices().plugins.saveConfig({
    id: WINDOW_PREFERENCES_OWNER,
    revision: config.revision,
    overrides: { ...config.overrides, closeBehavior: value },
  });
}
