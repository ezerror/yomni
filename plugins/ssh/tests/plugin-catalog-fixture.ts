import { PLUGIN_READ_PERMISSION } from "@yomni/contracts/plugin-catalog";
import type { PluginSource } from "@yomni/plugin-host";

const readPermission = {
  id: PLUGIN_READ_PERMISSION,
  title: "Read plugin catalog",
  description: "Read installed plugin declarations",
  scope: "global",
} as const;

/** Standalone runtimes lack the desktop's embedded permission owner. */
export const pluginCatalogFixture: PluginSource = {
  manifest: {
    id: "example.plugin-catalog",
    name: "Plugin catalog fixture",
    version: "1",
    apiVersion: 1,
    main: "test",
    permissions: [],
    contributions: ["permissions"],
    declarations: { provides: { permissions: [readPermission] } },
  },
  load: async () => ({
    activate: async () => ({ permissions: [readPermission] }),
  }),
};
