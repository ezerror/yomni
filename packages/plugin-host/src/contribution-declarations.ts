import type { PluginContributions, PluginManifest } from "@yomni/contracts";

/** Check every contribution before any adapter or registry can publish it. */
export function validateContributionDeclarations(
  manifest: PluginManifest,
  contributions: PluginContributions | void,
  adapterKeys: ReadonlySet<string> = new Set(),
): void {
  if (contributions) {
    const prototype = Object.getPrototypeOf(contributions);
    if (prototype !== Object.prototype && prototype !== null)
      throw new Error(
        "Invalid contribution object: expected own data properties",
      );
    if (Object.getOwnPropertySymbols(contributions).length)
      throw new Error(
        "Invalid contribution object: symbol keys are not supported",
      );
    for (const [key, descriptor] of Object.entries(
      Object.getOwnPropertyDescriptors(contributions),
    )) {
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
        throw new Error(
          `Invalid contribution property: ${key}; expected enumerable data property`,
        );
    }
  }
  const declared = new Set<string>(manifest.contributions ?? []);
  for (const [key, value] of Object.entries(contributions ?? {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (adapterKeys.has(key)) continue;
    if (key === "renderers") continue; // bindUiRenderers matches each handler against a declared slot.
    if (key === "ui") {
      for (const ui of contributions?.ui ?? []) {
        if (!manifest.extensions?.some((extension) => extension === ui.slot))
          throw new Error(
            `Undeclared UI extension: ${ui.slot}; add manifest.extensions`,
          );
      }
    } else if (key === "settings") {
      if (!manifest.settings)
        throw new Error(
          "Undeclared contribution: settings; add manifest.settings",
        );
    } else if (key === "services") {
      for (const name of Object.keys(contributions?.services ?? {})) {
        if (!manifest.provides?.[name] && !declared.has("services"))
          throw new Error(
            `Undeclared service: ${name}; add manifest.provides or manifest.contributions services`,
          );
      }
    } else if (!declared.has(key)) {
      throw new Error(
        `Undeclared contribution: ${key}; add manifest.contributions`,
      );
    }
  }
}
