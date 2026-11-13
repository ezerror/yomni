import { resolveBundleMembers, type PluginStatus } from "@yomni/contracts";

/** Bundles and independent plugins share one catalog; members live in details. */
export function pluginCatalogEntries(
  plugins: readonly PluginStatus[],
): PluginStatus[] {
  const standaloneIds = new Set(
    standalonePlugins(plugins).map((item) => item.manifest.id),
  );
  return plugins.filter(
    (item) =>
      Boolean(item.manifest.bundle) || standaloneIds.has(item.manifest.id),
  );
}

/** Catalog grouping follows membership even while a bundle or member is disabled. */
export function standalonePlugins(
  plugins: readonly PluginStatus[],
): PluginStatus[] {
  const groupedIds = new Set(
    plugins.flatMap((item) =>
      bundleMembers(item, plugins).map((member) => member.manifest.id),
    ),
  );
  return plugins.filter(
    (item) =>
      !item.manifest.bundle &&
      item.manifest.kind !== "skill" &&
      !groupedIds.has(item.manifest.id),
  );
}

export function bundleMembers(
  item: PluginStatus,
  plugins: readonly PluginStatus[],
): PluginStatus[] {
  if (!item.manifest.bundle) return [];
  try {
    const ids = new Set(
      resolveBundleMembers(
        item.manifest,
        plugins.map((plugin) => plugin.manifest),
      ).map((manifest) => manifest.id),
    );
    return plugins.filter((plugin) => ids.has(plugin.manifest.id));
  } catch {
    const ids = new Set(
      item.manifest.bundle.members.map((member) => member.id),
    );
    return plugins.filter((plugin) => ids.has(plugin.manifest.id));
  }
}
export function bundleEnabled(
  item: PluginStatus,
  plugins: readonly PluginStatus[],
): boolean {
  if (!item.manifest.bundle) return item.enabled && item.granted;
  if (!bundleComplete(item, plugins)) return false;
  const members = bundleMembers(item, plugins);
  return (
    item.enabled &&
    item.granted &&
    members.length > 0 &&
    members.every((member) => member.enabled && member.granted && !member.error)
  );
}

export function bundleComplete(
  item: PluginStatus,
  plugins: readonly PluginStatus[],
): boolean {
  try {
    resolveBundleMembers(
      item.manifest,
      plugins.map((plugin) => plugin.manifest),
    );
    return true;
  } catch {
    return false;
  }
}
