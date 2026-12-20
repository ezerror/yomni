import { useEffect, useRef, useState } from "react";
import type { PluginFrontendApi } from "@yomni/contracts";

export type DefaultApp = { name: string; icon?: string };
type CachedIcon = { application?: DefaultApp; expires: number };
type Associations = {
  defaultApplication?: DefaultApp;
  nearbyApplications?: (DefaultApp | null)[];
};
type Entry = { name: string; kind: "directory" | "file" };

function suffix(path: string) {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Look up icons only on selection. Include a few sibling types in the same
 * local Shell request, without starting a process just to populate the tree. */
export function useDefaultApplication(
  api: Pick<PluginFrontendApi, "command">,
  path: string | undefined,
  enabled: boolean,
  siblings: readonly Entry[] | undefined,
): DefaultApp | undefined {
  const cache = useRef(new Map<string, CachedIcon>());
  const pending = useRef(new Map<string, Promise<void>>());
  // A selected sibling may outlive a failed or unsupported batch. Recheck
  // its own entry after the shared request settles.
  const [revision, refresh] = useState(0);
  const key = suffix(path ?? "");

  useEffect(() => {
    if (!enabled || !path || !key) return;
    const now = Date.now();

    function remember(ext: string, entry: CachedIcon) {
      cache.current.delete(ext);
      if (cache.current.size >= 128)
        cache.current.delete(cache.current.keys().next().value!);
      cache.current.set(ext, entry);
    }
    const fresh = (ext: string) => (cache.current.get(ext)?.expires ?? 0) > now;
    if (fresh(key)) return;
    let request = pending.current.get(key);
    if (!request) {
      const nearby = new Set<string>();
      for (const entry of siblings?.slice(0, 32) ?? []) {
        if (entry.kind !== "file") continue;
        const ext = suffix(entry.name);
        if (
          ext !== key &&
          /^\.[a-z0-9][a-z0-9+_-]{0,15}$/.test(ext) &&
          !fresh(ext) &&
          !pending.current.has(ext)
        )
          nearby.add(ext);
        if (nearby.size === 7) break;
      }
      const types = [key, ...nearby];
      request = api.command
        .execute<Associations>("yomni.file-manager.default-application", {
          path,
          ...(nearby.size ? { nearby: [...nearby] } : {}),
        })
        .then((value) => {
          const apps = [
            value?.defaultApplication,
            ...(value?.nearbyApplications ?? []),
          ];
          for (const [i, ext] of types.entries()) {
            if (i >= apps.length) break;
            remember(ext, {
              application: apps[i] ?? undefined,
              expires: Date.now() + 5 * 60_000,
            });
          }
        })
        .catch(() => {
          remember(key, { expires: Date.now() + 15_000 });
        })
        .finally(() => {
          for (const ext of types) pending.current.delete(ext);
        });
      for (const ext of types) pending.current.set(ext, request);
    }
    let active = true;
    void request.then(() => {
      if (active) refresh((n) => n + 1);
    });
    return () => {
      active = false;
    };
  }, [api, path, key, enabled, siblings, revision]);

  return enabled ? cache.current.get(key)?.application : undefined;
}
