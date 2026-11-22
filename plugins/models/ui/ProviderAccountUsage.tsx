import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { ModelProfile } from "@yomni/contracts";
import type { ModelProviderUsage } from "@yomni/contracts/model-endpoint";
import { ProviderUsageCard } from "@yomni/ui/account-usage";
export function ProviderAccountUsage({
  profile,
  compact = false,
}: {
  profile: ModelProfile;
  compact?: boolean;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation("core");
  const [value, setValue] = useState<ModelProviderUsage>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    void services.models
      .accountUsage(profile, refresh > 0, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setValue(result);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setValue((previous) =>
            previous
              ? { ...previous, state: "unavailable", error: "network" }
              : undefined,
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [profile.id, profile.updatedAt, refresh]);
  return (
    <ProviderUsageCard
      compact={compact}
      value={value}
      busy={busy}
      locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      onRefresh={() => setRefresh((count) => count + 1)}
    />
  );
}
