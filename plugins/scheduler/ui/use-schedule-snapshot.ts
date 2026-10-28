import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PluginHostWorkbenchApi,
  PluginSurfaceSnapshot,
} from "@anypal/contracts";

/** Props carry the initial view; live changes and action receipts use the bound API. */
export function useScheduleSnapshot(
  api: PluginHostWorkbenchApi,
  initial: PluginSurfaceSnapshot,
  active: boolean,
) {
  const [snapshot, setSnapshot] = useState(initial);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const accept = useCallback((next: PluginSurfaceSnapshot) => {
    generation.current++;
    setSnapshot(next);
    setFailed(false);
  }, []);
  useEffect(() => {
    if (!active) return;
    let alive = true,
      running = false,
      pending = false;
    const refresh = async () => {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        do {
          pending = false;
          const version = generation.current;
          const next = await api.snapshot();
          if (alive && version === generation.current) {
            setSnapshot(next);
            setFailed(false);
          }
        } while (alive && pending);
      } catch (error) {
        if (alive) {
          console.warn("Schedule snapshot failed", error);
          setFailed(true);
        }
      } finally {
        running = false;
      }
    };
    const changed = api.onChanged(() => {
      generation.current++;
      void refresh();
    });
    const theme = api.onThemeChanged((value) =>
      setSnapshot((current) => ({ ...current, theme: value })),
    );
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
