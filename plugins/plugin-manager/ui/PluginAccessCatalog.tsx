import { useTranslation } from "react-i18next";
import type { PluginManifest, PluginStatus } from "@yomni/contracts";
import { ExtensionAccessCatalog } from "@yomni/ui/extension-access-catalog";
import { collectPluginAccess } from "@yomni/ui/plugin-access-catalog";

export function PluginAccessCatalog({
  manifest,
  installed = [],
  status,
  compact = false,
  available = [],
}: {
  manifest: PluginManifest;
  installed?: readonly PluginStatus[] | undefined;
  status?: PluginStatus | undefined;
  compact?: boolean;
  available?: readonly PluginManifest[];
}) {
  const { i18n } = useTranslation();
  const access = collectPluginAccess(
    manifest,
    installed,
    status,
    i18n.language,
    available,
  );
  return (
    <ExtensionAccessCatalog
      key={manifest.id}
      {...access}
      view={compact ? "standard" : "detail"}
      locale={i18n.language}
      compact={compact}
      reviewContext={status ? "installed" : "install"}
    />
  );
}

// Dialog handles Escape in capture. Give an active search or drill-down
// priority over dismissing its parent, including inside a plugin ShadowRoot.
export function handleAccessEscape(event: KeyboardEvent) {
  const target = event.composedPath()[0];
  if (!(target instanceof Element)) return false;
  const panel = target.closest(".yomni-extension-access-catalog");
  if (!panel) return false;
  if (
    event.isComposing ||
    (target instanceof HTMLInputElement && target.value)
  ) {
    event.preventDefault();
    return true;
  }
  const back = panel.querySelector<HTMLButtonElement>(".access-overview-back");
  if (!back) return false;
  event.preventDefault();
  back.click();
  return true;
}
