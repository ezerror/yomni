import { legacyUiSlotId, type PluginManifest } from "@yomni/contracts";

export type CoverArtwork =
  | "assistant"
  | "blocks"
  | "branch"
  | "companion"
  | "design"
  | "diagram"
  | "film"
  | "globe"
  | "landscape"
  | "library"
  | "media"
  | "memory"
  | "messages"
  | "runtime"
  | "timeline"
  | "timer"
  | "tree"
  | "wave";

const iconArtwork = new Map<string, CoverArtwork>([
  ["bot", "assistant"],
  ["blocks", "blocks"],
  ["book", "library"],
  ["book-open", "library"],
  ["brain", "memory"],
  ["chart-no-axes-column-increasing", "timeline"],
  ["clock", "timer"],
  ["code", "branch"],
  ["database", "library"],
  ["globe", "globe"],
  ["image", "landscape"],
  ["image-icon", "landscape"],
  ["message", "messages"],
  ["palette", "design"],
  ["paw-print", "companion"],
  ["play", "film"],
  ["route", "timeline"],
  ["timer", "timer"],
  ["workflow", "diagram"],
]);

/** Match public icon and extension declarations, independent of locale or publisher. */
export function coverArtwork(
  manifest: PluginManifest,
  memberIcons?: readonly (string | undefined)[],
): CoverArtwork | undefined {
  const { category, icon } = manifest;
  const named = icon && iconArtwork.get(icon);
  if (named) return named;

  const hasSlot = (slot: string) =>
    manifest.declarations?.consumes?.slots?.some(
      ({ target }) => "slot" in target && target.slot === slot,
    ) ||
    manifest.extensions?.some(
      (position) =>
        position !== "yomni.ui.settings" && legacyUiSlotId(position) === slot,
    );

  if (icon === "git-branch")
    return hasSlot("yomni.app-conversations.composer-environment")
      ? "tree"
      : "branch";
  if (hasSlot("yomni.app-conversations.composer-edge")) return "companion";
  if (icon === "sparkles") return "wave";
  if (!icon && manifest.provides) {
    const contracts = Object.values(manifest.provides).map(
      ({ contract }) => contract,
    );
    if (contracts.includes("yomni.assistants")) return "companion";
    if (contracts.includes("yomni.agent.runtime")) return "runtime";
    if (contracts.includes("yomni.conversations.executors")) return "diagram";
  }
  if (manifest.theme || category === "appearance") return "landscape";
  if (category === "knowledge") return "library";
  if (category === "media") return "media";
  if (
    category === "personalization" &&
    hasSlot("yomni.app-conversations.window-overlays")
  )
    return "film";
  if (category === "productivity") {
    if (hasSlot("yomni.app-conversations.workbenches")) return "diagram";
    if (hasSlot("yomni.composer.before-input")) return "design";
  }
  if (manifest.bundle) {
    for (const icon of memberIcons ?? []) {
      const art = icon && iconArtwork.get(icon);
      if (art) return art;
    }
    return "blocks";
  }
  return undefined;
}
