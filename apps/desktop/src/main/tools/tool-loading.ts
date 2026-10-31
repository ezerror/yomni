import type { ToolLoadingMode } from "@anypal/contracts";
import type { CompositionLayer } from "@anypal/plugin-host";

/** Legacy enabled=true means discoverable, never an arbitrary resident selection. */
export function resolveToolLoading(
  layers: readonly CompositionLayer[],
  profile: string,
  id: string,
) {
  let mode: ToolLoadingMode = "on-demand";
  let source: CompositionLayer["level"] = "default";
  let override: ToolLoadingMode | null = null;
  for (const layer of layers) {
    if (layer.error) return { mode: "off" as const, source, override };
    const entry = layer.document?.profiles?.[profile]?.tools?.[id];
    const next =
      entry?.loadingMode ??
      (typeof entry?.enabled === "boolean"
        ? entry.enabled
          ? "on-demand"
          : "off"
        : undefined);
    if (!next) continue;
    mode = next;
    source = layer.level;
    if (layer.level === "project") override = next;
  }
  return { mode, source, override };
}
