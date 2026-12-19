import type {
  PluginHostWorkbenchApi,
  PluginSurfaceSnapshot,
} from "@yomni/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

type SnapshotApi = Pick<
  PluginHostWorkbenchApi,
  "ready" | "snapshot" | "onChanged" | "onThemeChanged"
>;

/** Consume an admitted view once. The workbench host forwards changes
 * during opening. Resumed surfaces and other outlets still need a read. */
export function useHostSurfaceSnapshot(
  api: SnapshotApi,
  initial: PluginSurfaceSnapshot,
  active = true,
) {
  const [snapshot, setSnapshot] = useState(initial);
  const [failed, setFailed] = useState(false);
  const seed = useRef(
    active && initial.slot === "workbench" && initial.view.data != null ? api : null,
  );
  const generation = useRef(0);
  const accept = useCallback((next: PluginSurfaceSnapshot) => {
    generation.current++;
    setSnapshot(next);
    setFailed(false);
  }, []);

  useEffect(() => {
    if (!active) {
      seed.current = null;
      return;
    }
    let alive = true;
    let running = false;
    let pending = false;
    const refresh = async () => {
      generation.current++;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      do {
        pending = false;
        const version = generation.current;
        try {
          const next = await api.snapshot();
          if (alive && version === generation.current) {
            setSnapshot(next);
            setFailed(false);
          }
        } catch {
          if (alive && version === generation.current) setFailed(true);
        }
      } while (alive && pending);
      running = false;
    };
    const before = generation.current;
    const changed = api.onChanged(() => void refresh());
    const theme = api.onThemeChanged(value => {
      if (alive) setSnapshot(current => ({ ...current, theme: value }));
    });
    void api.ready().then(() => {
      if (!alive) return;
      if (seed.current !== api && before === generation.current) void refresh();
      seed.current = null;
    }).catch(() => {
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
