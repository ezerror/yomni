import { ModelSettingsPage } from "./ModelSettingsPage";
import type { ModelSettingsNavigation } from "./settings-navigation";
import { useModelProfiles } from "./useModelProfiles";
export { ModelApiUsageStatus, ModelQuotaStatus } from "./ModelQuotaStatus";
export { AgentLaunchSettings } from "./AgentLaunchSettings";
export default function ModelSettings({
  initialPage,
  onNavigateSettings,
}: ModelSettingsNavigation) {
  const api = useModelProfiles();
  return (
    <ModelSettingsPage
      initialPage={initialPage}
      profiles={api.profiles}
      onChanged={api.refresh}
      onNavigateSettings={onNavigateSettings}
    />
  );
}
