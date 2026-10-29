import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PluginHostWorkbenchApi,
  PluginSurfaceSnapshot,
} from "@anypal/contracts";

type SnapshotApi = Pick<
  PluginHostWorkbenchApi,
  "ready" | "snapshot" | "onChanged" | "onThemeChanged"
>;

export function useWorkflowSnapshot(
  api: SnapshotApi,
  initial: PluginSurfaceSnapshot,
  active = true,
) {
  const [snapshot, setSnapshot] = useState(initial);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const accept = useCallback((next: PluginSurfaceSnapshot) => {
    generation.current++;
    setSnapshot(next);
    setFailed(false);
  }, []);
  // Host props seed this mounted view. Its wrapper may be recreated with the
  // original view; only bound API receipts and subscriptions advance live data.
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let running = false;
    let pending = false;
    const refresh = async () => {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        do {
          pending = false;
          const selected = generation.current;
          const next = await api.snapshot();
          if (alive && selected === generation.current) {
            setSnapshot(next);
            setFailed(false);
          }
        } while (alive && pending);
      } catch {
        if (alive) setFailed(true);
      } finally {
        running = false;
      }
    };
    const changed = api.onChanged(() => {
      generation.current++;
      void refresh();
    });
    const theme = api.onThemeChanged((value) => {
      if (alive) setSnapshot((current) => ({ ...current, theme: value }));
    });
    void api
      .ready()
      .then(refresh)
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      generation.current++;
      changed();
      theme();
    };
  }, [api, active]);
  return { snapshot, failed, accept };
}
