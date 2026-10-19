import { useEffect, useRef, useState } from "react";
import type { PluginFrontendApi } from "@pal/contracts";

type CachedIcon = { icon?: string; expires: number };

/** Prefetch on selection and share in-flight queries for the same file type. */
export function useDefaultAppIcon(
  api: Pick<PluginFrontendApi, "commands">,
  path: string | undefined,
  enabled: boolean,
): string | undefined {
  const cache = useRef(new Map<string, CachedIcon>());
  const pending = useRef(new Map<string, Promise<CachedIcon>>());
  const [resolved, setResolved] = useState<{ key: string; icon?: string }>();
  const name = path?.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const key = dot >= 0 ? name.slice(dot).toLowerCase() : "";

  useEffect(() => {
    if (!enabled || !path || !key) return;
    let active = true;
    const cached = cache.current.get(key);
    if (cached && cached.expires > Date.now()) {
      setResolved({ key, icon: cached.icon });
      return;
    }
    let request = pending.current.get(key);
    if (!request) {
      request = api.commands.execute<{ defaultApplication?: { icon?: string } }>(
        "pal.file-manager.default-application", { path },
      ).then((response): CachedIcon => ({
        icon: response?.defaultApplication?.icon,
        expires: Date.now() + 5 * 60_000,
      })).catch((): CachedIcon => ({ expires: Date.now() + 15_000 }));
      pending.current.set(key, request);
      void request.then((value) => {
        pending.current.delete(key);
        if (cache.current.size >= 128)
          cache.current.delete(cache.current.keys().next().value!);
        cache.current.set(key, value);
      });
    }
    void request.then((value) => {
      if (active) setResolved({ key, icon: value.icon });
    });
    return () => { active = false; };
  }, [api, path, key, enabled]);

  if (!enabled) return;
  const cached = cache.current.get(key);
  return cached ? cached.icon : resolved?.key === key ? resolved.icon : undefined;
}
