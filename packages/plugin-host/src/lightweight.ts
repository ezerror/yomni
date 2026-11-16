import type { PluginManifest, PluginModule } from "@yomni/contracts";

/** Host-owned adapter: frontend-only packages never evaluate backend JavaScript. */
export function lightweightModule(manifest: PluginManifest): PluginModule {
  if (!manifest.lightweight) throw new Error("Not a lightweight panel");
  return {
    activate: async () => ({
      ui: [
        {
          id: `${manifest.id}.panel`,
          slot: "yomni.ui.panel",
          scope: "project",
          frontend: manifest.lightweight!.frontend,
          launcher: { title: manifest.name, icon: "box" },
          requiredPermissions: manifest.declarations?.consumes?.commands?.length
            ? manifest.permissions
            : [],
          commands:
            manifest.declarations?.consumes?.commands?.map((c) => c.id) ?? [],
          render: async () => ({ title: manifest.name, children: [] }),
        },
      ],
    }),
  };
}
