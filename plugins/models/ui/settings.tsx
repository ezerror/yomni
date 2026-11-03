import { ModelSettingsPage } from "./ModelSettingsPage";
import { useModelProfiles } from "./useModelProfiles";
export default function ModelSettings({
  initialPage,
}: {
  initialPage?: string;
}) {
  const api = useModelProfiles();
  return (
    <ModelSettingsPage
      initialPage={initialPage}
      profiles={api.profiles}
      onChanged={api.refresh}
    />
  );
}
