import type { PluginManifest } from "./plugins";

/** Resolve package membership without changing runtime service dependency edges. */
export function resolveBundleMembers(
  root: PluginManifest,
  manifests: readonly PluginManifest[],
): PluginManifest[] {
  const catalog = new Map(manifests.map((manifest) => [manifest.id, manifest]));
  const found = new Map<string, PluginManifest>();
  const visiting = new Set<string>();
  const visit = (manifest: PluginManifest) => {
    if (!manifest.bundle) {
      found.set(manifest.id, manifest);
      return;
    }
    if (visiting.has(manifest.id))
      throw new Error("Circular bundle composition: " + manifest.id);
    visiting.add(manifest.id);
    for (const member of manifest.bundle.members) {
      const target = catalog.get(member.id);
      if (!target || target.version !== member.version)
        throw new Error(
          `Install compatible bundle member first: ${member.id}@${member.version}`,
        );
      visit(target);
    }
    visiting.delete(manifest.id);
  };
  visit(root);
  return [...found.values()];
}
