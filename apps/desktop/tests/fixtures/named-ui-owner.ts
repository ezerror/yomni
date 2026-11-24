import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginSource } from "@yomni/plugin-host";

/** Use the production slot contracts in backend tests without starting the entire desktop UI. */
export function namedUiOwner(
  directory: "conversation-views" | "composer",
): PluginSource {
  const owner = readPluginManifest(
    new URL(`../../../../plugins/${directory}/`, import.meta.url),
  );
  const slots =
    owner.declarations?.provides?.slots?.filter(
      (slot) => slot.kind.id === "yomni.ui.renderer",
    ) ?? [];
  return {
    manifest: {
      id: owner.id,
      name: owner.name,
      version: owner.version,
      apiVersion: owner.apiVersion,
      main: "test",
      permissions: [],
      contributions: ["slots"],
      declarations: { provides: { slots } },
    },
    load: async () => ({ activate: async () => ({ slots }) }),
  };
}
