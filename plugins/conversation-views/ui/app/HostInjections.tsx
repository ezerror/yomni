import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { applicationPlatform } from "@yomni/plugin-sdk/application";
import {
  observePluginChanges,
  affectsPluginDeclarations,
} from "@yomni/plugin-sdk/application-clients";
import { useEffect, useRef } from "react";
import { createLatestRefresh } from "@yomni/ui-runtime/latest-refresh";
import {
  readThemePreferences,
  themePluginIdFor,
  THEME_CHANGE_EVENT,
  saveThemePreferences,
} from "@yomni/ui-runtime/theme";

type InjectionModule = {
  default?: (context: {
    pluginId: string;
    projectId: string;
    currentSessionId: () => string;
    onSessionChanged: (listener: (sessionId: string) => void) => () => void;
    setTheme: (mode: "system" | "light" | "dark") => void;
    signal: AbortSignal;
  }) => void | (() => void) | Promise<void | (() => void)>;
};

/** Opt-in, unisolated customization. Never used for ordinary plugin frontends. */
export function HostInjections({
  projectId,
  sessionId,
}: {
  projectId: string;
  sessionId: string;
}): null {
  const sessionRef = useRef(sessionId);
  const sessionListeners = useRef(new Set<(sessionId: string) => void>());
  sessionRef.current = sessionId;
  useEffect(() => {
    for (const listener of sessionListeners.current) listener(sessionId);
  }, [sessionId]);
  useEffect(() => {
    let generation = 0;
    let disposed = false;
    const active = new Map<
      string,
      { signature: string; cleanup: () => void }
    >();
    const refresh = createLatestRefresh(async (isCurrent) => {
      const current = ++generation;
      const snapshot = await scopedPlugins(projectId, undefined)
        .select({ declares: "hostInjection" })
        .catch(() => null);
      if (disposed || current !== generation || !isCurrent() || !snapshot)
        return;
      const wanted = snapshot.plugins.filter(
        (item) =>
          item.effectiveEnabled &&
          item.granted &&
          item.manifest.hostInjection &&
          item.manifest.permissions.includes("yomni.host.inject") &&
          (!item.manifest.theme ||
            themePluginIdFor(readThemePreferences()) === item.manifest.id),
      );
      const wantedIds = new Set(wanted.map((item) => item.manifest.id));
      for (const [id, entry] of active) {
        if (!wantedIds.has(id)) {
          entry.cleanup();
          active.delete(id);
        }
      }
      for (const item of wanted) {
        if (disposed || current !== generation || !isCurrent()) return;
        const signature = JSON.stringify([
          item.manifest,
          item.package?.digest,
          item.revisionId,
        ]);
        const previous = active.get(item.manifest.id);
        if (previous?.signature === signature) continue;
        if (previous) {
          previous.cleanup();
          active.delete(item.manifest.id);
        }
        const controller = new AbortController();
        let style: HTMLStyleElement | undefined;
        let dispose: (() => void) | undefined;
        const cleanup = () => {
          controller.abort();
          try {
            dispose?.();
          } catch (error) {
            console.error(
              "Host injection cleanup failed",
              item.manifest.id,
              error,
            );
          }
          style?.remove();
        };
        try {
          const assets = await scopedPlugins(projectId).hostInjection({
            owner: item.manifest.id,
          });
          if (disposed || current !== generation || !isCurrent()) return;
          if (assets.stylesheet) {
            style = document.createElement("style");
            style.dataset.hostInjection = item.manifest.id;
            style.textContent = assets.stylesheet;
            document.head.append(style);
          }
          if (assets.script) {
            const url = URL.createObjectURL(
              new Blob([assets.script], { type: "text/javascript" }),
            );
            try {
              const module = (await import(
                /* @vite-ignore */ url
              )) as InjectionModule;
              if (disposed || current !== generation || !isCurrent()) {
                cleanup();
                return;
              }
              dispose =
                (await module.default?.({
                  pluginId: item.manifest.id,
                  projectId,
                  currentSessionId: () => sessionRef.current,
                  onSessionChanged: (listener) => {
                    sessionListeners.current.add(listener);
                    return () => sessionListeners.current.delete(listener);
                  },
                  setTheme: (mode) =>
                    saveThemePreferences(
                      { ...readThemePreferences(), mode },
                      applicationPlatform(),
                    ),
                  signal: controller.signal,
                })) ?? undefined;
            } finally {
              URL.revokeObjectURL(url);
            }
          }
          if (disposed || current !== generation || !isCurrent()) cleanup();
          else active.set(item.manifest.id, { signature, cleanup });
        } catch (error) {
          cleanup();
          console.error("Host injection failed", item.manifest.id, error);
        }
      }
    });
    const unsubscribe = observePluginChanges((event) => {
      if (affectsPluginDeclarations(event)) void refresh.refresh();
    });
    const onThemeChange = () => void refresh.refresh();
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    void refresh.refresh();
    return () => {
      disposed = true;
      refresh.dispose();
      generation++;
      unsubscribe();
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      for (const entry of active.values()) entry.cleanup();
      active.clear();
      sessionListeners.current.clear();
    };
  }, [projectId]);
  return null;
}
