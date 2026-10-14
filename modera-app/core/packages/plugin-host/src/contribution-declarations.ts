import type { PluginContributions, PluginManifest } from "@modera/contracts";

/** Check every contribution before any adapter or registry can publish it. */
export function validateContributionDeclarations(
  manifest: PluginManifest,
  contributions: PluginContributions | void,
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
    if (key === "ui") {
      for (const ui of contributions?.ui ?? []) {
        if (
          !manifest.extensions?.includes(ui.slot) &&
          !(ui.slot === "panel" && manifest.extensions?.includes("ui.panel"))
        )
          throw new Error(
            `Undeclared UI extension: ${ui.slot}; add manifest.extensions`,
          );
      }
    } else if (key === "tools" || key === "skills") {
      if (!manifest[key]?.length)
        throw new Error(`Undeclared contribution: ${key}; add manifest.${key}`);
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
