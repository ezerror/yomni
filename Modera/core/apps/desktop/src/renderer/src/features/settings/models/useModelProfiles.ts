import { useCallback, useEffect, useMemo, useState } from "react";
import type { ModelProfile } from "@modera/contracts";

export function useModelProfiles() {
  const [profiles, setProfiles] = useState<readonly ModelProfile[]>([]);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const values = await window.modera.models.listProfiles();
    setProfiles(values);
    setError("");
  }, []);
  useEffect(() => {
    void refresh().catch((cause: unknown) => setError(String(cause)));
  }, [refresh]);
  const enabledProfiles = useMemo(
    () => profiles.filter((profile) => profile.enabled),
    [profiles],
  );
  return { profiles, enabledProfiles, refresh, error };
}
