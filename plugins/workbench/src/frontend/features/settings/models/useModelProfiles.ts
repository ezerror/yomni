import { workbenchServices } from "../../../services";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ModelProfile } from "@anypal/contracts";

export function useModelProfiles() {
  const [profiles, setProfiles] = useState<readonly ModelProfile[]>([]);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const values = await workbenchServices().models.list();
    setProfiles(values);
    setError("");
  }, []);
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
  return { profiles, enabledProfiles, refresh, error };
}
