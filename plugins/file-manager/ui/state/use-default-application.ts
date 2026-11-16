import { useEffect, useRef, useState } from "react";
import type { PluginFrontendApi } from "@yomni/contracts";

export type DefaultApp = { name: string; icon?: string };
type CachedIcon = { application?: DefaultApp; expires: number };

/** Prefetch on selection and share in-flight queries for the same file type. */
export function useDefaultApplication(
  api: Pick<PluginFrontendApi, "command">,
  path: string | undefined,
  enabled: boolean,
): DefaultApp | undefined {
  const cache = useRef(new Map<string, CachedIcon>());
  const pending = useRef(new Map<string, Promise<CachedIcon>>());
  const [resolved, setResolved] = useState<{
    key: string;
    application?: DefaultApp;
  }>();
  const name = path?.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const key = dot >= 0 ? name.slice(dot).toLowerCase() : "";

  useEffect(() => {
    if (!enabled || !path || !key) return;
    let active = true;
    const cached = cache.current.get(key);
    if (cached && cached.expires > Date.now()) {
      setResolved({ key, application: cached.application });
      return;
    }
    let request = pending.current.get(key);
    if (!request) {
      request = api.command
        .execute<{ defaultApplication?: DefaultApp }>(
          "yomni.file-manager.default-application",
          { path },
        )
        .then((response): CachedIcon => ({
          application: response?.defaultApplication,
          expires: Date.now() + 5 * 60_000,
        }))
        .catch((): CachedIcon => ({ expires: Date.now() + 15_000 }));
      pending.current.set(key, request);
      void request.then((value) => {
        pending.current.delete(key);
        if (cache.current.size >= 128)
          cache.current.delete(cache.current.keys().next().value!);
        cache.current.set(key, value);
      });
    }
    void request.then((value) => {
      if (active) setResolved({ key, application: value.application });
    });
    return () => {
      active = false;
    };
  }, [api, path, key, enabled]);

  if (!enabled) return;
  const cached = cache.current.get(key);
  return cached
    ? cached.application
    : resolved?.key === key
      ? resolved.application
      : undefined;
}
