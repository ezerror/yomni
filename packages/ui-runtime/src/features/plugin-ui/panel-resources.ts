import type { PluginPanelResources } from "@yomni/contracts";
import type { PresentationScope } from "./presentation-state";

type Shared = { value: unknown; dispose(): void; users: number };
const windows = new WeakMap<object, Map<string, Shared>>();

/** A renderer gets leases, never the registry or another port's platform. */
export function panelResources(
  windowKey: object,
  scope: Omit<PresentationScope, "sessionId"> & { projectId: string },
) {
  let records = windows.get(windowKey);
  if (!records) windows.set(windowKey, records = new Map());
  const identity = JSON.stringify([
    scope.account, scope.owner, scope.id, scope.revision, scope.projectId,
  ]);
  const leases = new Set<() => void>();
  let closed = false;
  const api: PluginPanelResources = {
    acquire<T>(name: string, create: () => { value: T; dispose(): void }) {
      if (closed) throw new DOMException("Closed panel", "AbortError");
      const key = identity + ":" + name;
      let entry = records.get(key);
      if (!entry) {
        const resource = create();
        entry = { users: 0, value: resource.value, dispose: () => resource.dispose() };
        records.set(key, entry);
      }
      const held = entry;
      held.users++;
      const release = () => {
        if (!leases.delete(release) || --held.users) return;
        records.delete(key);
        try {
          held.dispose();
        } catch (error) {
          console.warn("Could not release panel resource", error);
        }
      };
      leases.add(release);
      return { value: held.value as T, release };
    },
  };
  return {
    api,
    hasLiveResources: () => {
      for (const key of records.keys()) if (key.startsWith(identity + ":")) return true;
      return false;
    },
    close() {
      closed = true;
      for (const release of leases) release();
    },
  };
}
