import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ModelProfile } from "@yomni/contracts";

const emptyProfiles: readonly ModelProfile[] = [];

export function useModelProfiles() {
  const services = useApplicationServices();
  const [loaded, setProfiles] = useState<readonly ModelProfile[]>();
  const profiles = loaded ?? emptyProfiles;
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const values = await services.models.list();
    setProfiles(values);
    setError("");
  }, [services]);
  useEffect(() => {
    void refresh().catch((cause: unknown) => setError(String(cause)));
  }, [refresh]);
  const enabledProfiles = useMemo(
    () =>
      profiles.filter(
        (profile) => profile.enabled && profile.purpose !== "embedding",
      ),
    [profiles],
  );
  return {
    profiles,
    enabledProfiles,
    refresh,
    error,
    ready: loaded !== undefined || !!error,
  };
}
