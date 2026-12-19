import { ModelSettingsPage } from "./ModelSettingsPage";
import type { ModelSettingsNavigation } from "./settings-navigation";
import { useModelProfiles } from "./useModelProfiles";
export { ModelApiUsageStatus, ModelQuotaStatus } from "./ModelQuotaStatus";
export { AgentLaunchSettings } from "./AgentLaunchSettings";
export default function ModelSettings(navigation: ModelSettingsNavigation) {
  const api = useModelProfiles();
  return (
    <ModelSettingsPage
      {...navigation}
      profiles={api.profiles}
      profilesReady={api.ready}
      onChanged={api.refresh}
    />
  );
}
