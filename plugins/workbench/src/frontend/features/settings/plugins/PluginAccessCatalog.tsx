import { useTranslation } from "react-i18next";
import type { PluginManifest, PluginStatus } from "@anypal/contracts";
import { ExtensionAccessCatalog } from "@anypal/ui/extension-access-catalog";
import { collectPluginAccess } from "@anypal/ui/plugin-access-catalog";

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
      {...access}
      locale={i18n.language}
      compact={compact}
      reviewContext={status ? "installed" : "install"}
    />
  );
}
