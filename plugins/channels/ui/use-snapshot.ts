import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PluginHostWorkbenchApi,
  PluginSurfaceSnapshot,
} from "@anypal/contracts";
export function useSnapshot(
  api: PluginHostWorkbenchApi,
  initial: PluginSurfaceSnapshot,
  active: boolean,
) {
  const [snapshot, setSnapshot] = useState(initial),
    [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const accept = useCallback((next: PluginSurfaceSnapshot) => {
    generation.current++;
    setSnapshot(next);
    setFailed(false);
  }, []);
  useEffect(() => {
    if (!active) return;
    let alive = true,
      busy = false,
      pending = false;
    const refresh = async () => {
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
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
      } catch {
        if (alive) setFailed(true);
      } finally {
        busy = false;
      }
    };
    const changed = api.onChanged(() => {
      generation.current++;
      void refresh();
    });
    const theme = api.onThemeChanged((value) =>
      setSnapshot((valueNow) => ({ ...valueNow, theme: value })),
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
