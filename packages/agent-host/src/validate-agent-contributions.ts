import type { PluginContributions, PluginManifest } from "@anypal/contracts";

/** Transitional Agent adapter validation. The generic substrate does not interpret Agent declarations. */
export function validateAgentContributions(
  manifest: PluginManifest,
  contributions: PluginContributions | void,
): void {
  const sections = manifest.promptSections ?? [];
  const handlers = contributions?.promptSections ?? [];
  if (
    new Set(handlers.map((handler) => handler.id)).size !== handlers.length ||
    handlers.some(
      (handler) =>
        typeof handler.provide !== "function" ||
        !sections.some(
          (section) => section.id === handler.id && section.mode === "dynamic",
        ),
    ) ||
    sections.some(
      (section) =>
        section.mode === "dynamic" &&
        !handlers.some((handler) => handler.id === section.id),
    )
  )
    throw new Error(
      "Undeclared or missing dynamic prompt section implementation",
    );
  for (const key of ["tools", "skills"] as const)
    if (contributions?.[key]?.length && !manifest[key]?.length)
      throw new Error(`Undeclared contribution: ${key}; add manifest.${key}`);
}
