import { workbenchServices, observePublicTasks } from "../../services";
import { useSyncExternalStore } from "react";
import type { TaskSnapshot } from "@anypal/contracts";
let snapshot: readonly TaskSnapshot[] = [];
const listeners = new Set<() => void>();
let stop: (() => void) | undefined,
  timer: ReturnType<typeof setTimeout> | undefined,
  generation = 0;
const refresh = async () => {
  timer = undefined;
  const version = ++generation;
  try {
    const value = await workbenchServices().presentation.tasks();
    if (
      version === generation &&
      listeners.size &&
      JSON.stringify(value) !== JSON.stringify(snapshot)
    ) {
      snapshot = value;
      for (const listener of listeners) listener();
    }
  } catch {
    /* Revoked account/window must not receive stale task data. */
  }
};
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    stop = observePublicTasks(() => {
      timer ??= setTimeout(() => void refresh(), 100);
    });
    void refresh();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
      clearTimeout(timer);
      timer = undefined;
      ++generation;
      snapshot = [];
    }
  };
}
export function usePublicTasks() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
