import type { PluginManifest, PluginModule } from "@yomni/contracts";

/** Host-owned adapter: frontend-only packages never evaluate backend JavaScript. */
export function lightweightModule(manifest: PluginManifest): PluginModule {
  if (!manifest.lightweight) throw new Error("Not a lightweight panel");
  const binding = manifest.declarations?.consumes?.slots?.find(
    (entry) => entry.content.renderer === entry.id,
  );
  const renderer = {
    id: binding?.id ?? `${manifest.id}.panel`,

    ...(binding?.content.messagePresentation === true
      ? { messagePresentation: true }
      : {}),
    ...(binding?.content.sandboxDocuments === true
      ? { sandboxDocuments: true }
      : {}),
    ...(typeof binding?.content.contentDirective === "string"
      ? { contentDirective: binding.content.contentDirective }
      : {}),
    scope: "project" as const,
    frontend: manifest.lightweight!.frontend,
    launcher: { title: manifest.name, icon: "box" as const },
    requiredPermissions: manifest.declarations?.consumes?.commands?.length
      ? manifest.permissions
      : [],
    commands: manifest.declarations?.consumes?.commands?.map((c) => c.id) ?? [],
    render: async () => ({ title: manifest.name, children: [] }),
  };
  return {
    activate: async () =>
      binding
        ? { renderers: [renderer] }
        : { ui: [{ ...renderer, slot: "yomni.ui.panel" }] },
  };
}
