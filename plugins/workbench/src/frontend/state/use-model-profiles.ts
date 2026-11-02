import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModelProfile } from "@anypal/contracts/model-profiles";
import { useWorkbenchServices } from "../WorkbenchServices";

/** Model settings consume the model owner's live public projection; they own no profile store. */
export function useModelProfiles() {
  const { models } = useWorkbenchServices();
  const [profiles, setProfiles] = useState<readonly ModelProfile[]>([]);
  const [error, setError] = useState<unknown>();
  const current = useRef<AbortController | undefined>(undefined);
  const refreshing = useRef<Promise<void> | undefined>(undefined);
  const pending = useRef(false);
  const refresh = useCallback((): Promise<void> => {
    if (refreshing.current) {
      pending.current = true;
      return refreshing.current;
    }
    const controller = current.current;
    if (!controller || controller.signal.aborted) return Promise.resolve();
    const work = (async () => {
      do {
        pending.current = false;
        const values = await models.list({ signal: controller.signal });
        if (controller.signal.aborted || current.current !== controller) return;
        setProfiles(values);
        setError(undefined);
      } while (pending.current);
    })().finally(() => {
      if (refreshing.current === work) refreshing.current = undefined;
    });
    refreshing.current = work;
    return work;
  }, [models]);
  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    const events = models.subscribe({ signal: controller.signal });
    void (async () => {
      try {
        for await (const _event of events)
          void refresh().catch((cause) => {
            if (!controller.signal.aborted) setError(cause);
          });
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause);
      }
    })();
    void refresh().catch((cause) => {
      if (!controller.signal.aborted) setError(cause);
    });
    return () => {
      controller.abort();
      void events.return?.();
      refreshing.current = undefined;
      pending.current = false;
    };
  }, [models, refresh]);
  const enabledProfiles = useMemo(
    () =>
      profiles.filter(
        (profile) => profile.enabled && profile.purpose !== "embedding",
      ),
    [profiles],
  );
  return { profiles, enabledProfiles, refresh, error };
}
