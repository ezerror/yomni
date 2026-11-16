import type { ToolDefinition } from "@yomni/contracts/agent";

/**
 * Reads tool metadata from the package's independent Yomni declaration.
 *
 * The host parses and validates that manifest before the plugin is ever
 * loaded, so the declaration is already trustworthy at this point. Reading it
 * back keeps one source of truth: a tool's schema, title and permissions are
 * declared once, in the manifest, and the plugin code only supplies behaviour.
 *
 * ```ts
 * import manifest from "../yomni-manifest.json";
 * import { declaredTool } from "@yomni/plugin-sdk";
 *
 * const definition = declaredTool(manifest, "todo_manage");
 * ```
 */

/** Every tool the manifest declares, in declaration order. */
export function declaredTools(manifest: {
  readonly tools?: readonly unknown[];
}): readonly ToolDefinition[] {
  return (manifest.tools ?? []) as readonly ToolDefinition[];
}

/**
 * One declared tool by id. Throws when the manifest does not declare it, which
 * surfaces as a build or activation failure rather than a silently missing
 * tool.
 */
export function declaredTool(
  manifest: { readonly tools?: readonly unknown[] },
  id: string,
): ToolDefinition {
  const found = (manifest.tools ?? []).find(
    (tool) => (tool as { id?: string }).id === id,
  );
  if (!found) throw new Error(`Manifest does not declare tool "${id}"`);
  return found as ToolDefinition;
}
