import { basename } from "node:path";
import type { PluginSource } from "@yomni/plugin-host";
import { readPluginManifest } from "./plugin-package";

/** Supply a real slot declaration without starting the owner's other features. */
export function declaredUiSlot(
  directory: string,
  slotId: string,
): PluginSource {
  const { id, name, version, apiVersion, declarations } =
    readPluginManifest(directory);
  const slot = declarations?.provides?.slots?.find(
    (item) => item.id === slotId,
  );
  if (!slot)
    throw new Error("Slot missing from " + basename(directory) + ": " + slotId);
  const slots = [slot];
  return {
    manifest: {
      id,
      name,
      version,
      apiVersion,
      main: "test",
      permissions: [],
      contributions: ["slots"],
      declarations: { provides: { slots } },
    },
    load: async () => ({ activate: async () => ({ slots }) }),
  };
}
