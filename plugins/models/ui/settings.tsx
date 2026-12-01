import { ModelSettingsPage } from "./ModelSettingsPage";
import { useModelProfiles } from "./useModelProfiles";
export { ModelApiUsageStatus, ModelQuotaStatus } from "./ModelQuotaStatus";
export { AgentLaunchSettings } from "./AgentLaunchSettings";
export default function ModelSettings({
  initialPage,
  onNavigateSettings,
}: {
  initialPage?: string;
  onNavigateSettings?: ((section: string) => void) | undefined;
}) {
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
