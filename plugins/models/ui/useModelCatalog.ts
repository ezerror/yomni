import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";

import { useEffect, useSyncExternalStore } from "react";
import type { ModelCatalogSnapshot } from "@anypal/contracts";

type CatalogState = {
  catalog: ModelCatalogSnapshot | null;
  error: string;
  busy: boolean;
};
let state: CatalogState = { catalog: null, error: "", busy: false };
let requested = false;
const listeners = new Set<() => void>();
const snapshot = () => state;
function publish(next: CatalogState) {
  state = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
async function load(
  services: ReturnType<typeof useApplicationServices>,
  refresh: boolean,
) {
  if (state.busy) return;
  requested = true;
  publish({ ...state, busy: true, error: "" });
  try {
    const catalog = await (refresh
      ? services.models.catalog.refresh()
      : services.models.catalog.list());
    publish({ catalog, busy: false, error: "" });
    // Show cached metadata immediately; refresh stale facts without blocking editing.
    if (
      !refresh &&
      (!Number.isFinite(Date.parse(catalog.updatedAt)) ||
        Date.now() - Date.parse(catalog.updatedAt) > 24 * 60 * 60 * 1000)
    ) {
      void load(services, true);
    }
  } catch (cause) {
    publish({
      ...state,
      busy: false,
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
}
/** Shared parameter reference; never determines account model availability. */
export function useModelCatalog(enabled = true) {
  const services = useApplicationServices();
  const value = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    if (enabled && !requested) void load(services, false);
  }, [enabled, services]);
  return { ...value, refresh: () => load(services, true) };
}
