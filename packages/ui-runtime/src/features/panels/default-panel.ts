import { uiDescriptorSlotId } from "@yomni/contracts";
import type { PluginUiDescriptor } from "@yomni/contracts";

/** All installed panels participate through the same public launcher metadata. */
export function defaultPanel(
  descriptors: readonly PluginUiDescriptor[],
  region: "right" | "bottom",
) {
  return descriptors
    .filter(
      (item) =>
        uiDescriptorSlotId(item) === "yomni.app-conversations.panels" &&
        item.launcher?.defaultRegion === region,
    )
    .sort(
      (a, b) =>
        (a.launcher?.defaultOrder ?? 0) - (b.launcher?.defaultOrder ?? 0) ||
        a.id.localeCompare(b.id),
    )[0];
}
