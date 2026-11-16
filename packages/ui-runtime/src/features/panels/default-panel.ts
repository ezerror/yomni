import type { PluginUiDescriptor } from "@yomni/contracts";

/** All installed panels participate through the same public launcher metadata. */
export function defaultPanel(
  descriptors: readonly PluginUiDescriptor[],
  region: "right" | "bottom",
) {
  return descriptors
    .filter(
      (item) =>
        item.slot === "yomni.ui.panel" && item.launcher?.defaultRegion === region,
    )
    .sort(
      (a, b) =>
        (a.launcher?.defaultOrder ?? 0) - (b.launcher?.defaultOrder ?? 0) ||
        a.id.localeCompare(b.id),
    )[0];
}
