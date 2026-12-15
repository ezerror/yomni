import type { PluginSource } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";

/** Keep terminal fixtures on the declared permissions without opening a real model connection. */
export function terminalModelPermissions(): PluginSource {
  const { id, name, version, apiVersion, declarations } = readPluginManifest(
    new URL("../../../../plugins/models/", import.meta.url),
  );
  const permissions = declarations?.provides?.permissions?.filter(
    ({ id }) => id === "yomni.models.use" || id === "yomni.models.generate",
  ) ?? [];
  return {
    manifest: {
      id, name, version, apiVersion, main: "test", permissions: [],
      contributions: ["permissions"], declarations: { provides: { permissions } },
    },
    load: async () => ({ activate: async () => ({ permissions }) }),
  };
}
