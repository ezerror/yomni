import type { PluginManifest, PluginModule } from "@modera/contracts";

/** Host-owned adapter: frontend-only packages never evaluate backend JavaScript. */
export function lightweightModule(manifest: PluginManifest): PluginModule {
  if (!manifest.lightweight) throw new Error("Not a lightweight panel");
  return {
    activate: async () => ({
      ui: [
        {
          id: `${manifest.id}.panel`,
          slot: "panel",
          scope: "project",
          frontend: manifest.lightweight!.frontend,
          launcher: { title: manifest.name, icon: "box" },
          requiredPermissions: [],
          render: async () => ({ title: manifest.name, children: [] }),
        },
      ],
    }),
  };
}
