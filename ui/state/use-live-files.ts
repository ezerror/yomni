import { useEffect, useRef } from "react";
import type { PluginFrontendApi } from "@pal/contracts";
import { isDirty, updateTab, type FileData } from "./file-tabs";
import type { useFileTabs } from "./use-file-tabs";

type Entry = {
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
  extension?: string;
};
type GitEntry = {
  path: string;
  status:
    "added" | "deleted" | "modified" | "renamed" | "untracked" | "ignored";
};
type Options = {
  api: Pick<PluginFrontendApi, "commands" | "toast">;
  active: boolean;
  busy: boolean;
  tree: Record<string, Entry[]>;
  tabs: ReturnType<typeof useFileTabs>;
  showGit: boolean;
  setTree(
    change: (tree: Record<string, Entry[]>) => Record<string, Entry[]>,
  ): void;
  setGit(entries: GitEntry[]): void;
  zh: boolean;
};
/** Events invalidate only loaded data. Drafts and their save baselines never advance. */
export function useLiveFiles(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const notify = useRef<() => void>(() => {});
  const signature = JSON.stringify([
    Object.keys(options.tree).sort(),
    options.tabs.state.tabs.map((tab) => [tab.file.path, !!tab.restore]),
    options.showGit,
  ]);
  useEffect(() => {
    notify.current();
  }, [signature]);
  useEffect(() => {
    if (!options.active) return;
    let alive = true,
      running = false,
      full = true,
      gitPending = true,
      cursor: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wakeRetry: (() => void) | undefined;
    let lastGit = 0,
      warned = false;
    const paths = new Set<string>();
    const stamps = new Map<string, string | null>();
    const execute = <T>(id: string, input: unknown) =>
      options.api.commands.execute<T>(`pal.file-manager.${id}`, input);
    const schedule = () => {
      if (alive && !timer && !running)
        timer = setTimeout(() => {
          timer = undefined;
          void flush();
        }, 100);
    };
    const changed = () => {
      full = true;
      gitPending = true;
      schedule();
    };
    notify.current = changed;
    const flush = async () => {
      if (!alive) return;
      if (latest.current.busy) {
        schedule();
        return;
      }
      running = true;
      const all = full,
        events = [...paths];
      full = false;
      paths.clear();
      try {
        const current = latest.current;
        const open = new Set(
          current.tabs.current.current.tabs.map((tab) => tab.file.path),
        );
        for (const path of stamps.keys())
          if (!open.has(path)) stamps.delete(path);
        const directories = Object.keys(current.tree).filter(
          (directory) =>
            all ||
            events.some(
              (path) =>
                !path ||
                path === directory ||
                (path.includes("/")
                  ? path.slice(0, path.lastIndexOf("/"))
                  : "") === directory,
            ),
        );
        // Read in small batches so large expanded trees do not flood the dispatcher.
        for (
          let offset = 0;
          alive && offset < directories.length;
          offset += 4
        ) {
          await Promise.all(
            directories.slice(offset, offset + 4).map(async (path) => {
              try {
                const response = await execute<{
                  result?: { type: string; path: string; entries: Entry[] };
                }>("list", { path });
                if (!alive || response.result?.type !== "listing") return;
                const result = response.result;
                latest.current.setTree((old) => {
                  const next = { ...old, [path]: result.entries };
                  for (const cached of Object.keys(next)) {
                    if (
                      cached === path ||
                      (path && !cached.startsWith(path + "/"))
                    )
                      continue;
                    const child = (
                      path ? cached.slice(path.length + 1) : cached
                    ).split("/")[0];
                    if (
                      child &&
                      !result.entries.some(
                        (entry) =>
                          entry.kind === "directory" && entry.name === child,
                      )
                    )
                      delete next[cached];
                  }
                  return next;
                });
              } catch (error) {
                if (alive)
                  console.debug("Directory synchronization deferred", error);
              }
            }),
          );
        }
        const selected = latest.current.tabs.current.current.tabs.filter(
          (tab) =>
            !tab.restore &&
            (all ||
              events.some(
                (path) =>
                  !path ||
                  tab.file.path === path ||
                  tab.file.path.startsWith(path + "/"),
              )),
        );
        if (alive && selected.length) {
          const versions: { path: string; stamp: string | null }[] = [];
          for (
            let offset = 0;
            alive && offset < selected.length;
            offset += 32
          ) {
            const response = await execute<{ versions?: typeof versions }>(
              "sync",
              {
                paths: selected
                  .slice(offset, offset + 32)
                  .map((tab) => tab.file.path),
              },
            );
            versions.push(...(response.versions ?? []));
          }
          if (!alive) return;
          for (const version of versions) {
            if (!alive) return;
            const previous = stamps.get(version.path);
            stamps.set(version.path, version.stamp);
            const before = latest.current.tabs.current.current.tabs.find(
              (tab) => tab.file.path === version.path,
            );
            if (!before || before.restore) continue;
            if (version.stamp === null) {
              if (before.externalChange !== "deleted")
                latest.current.tabs.update((state) =>
                  updateTab(state, version.path, (tab) => ({
                    ...tab,
                    externalChange: "deleted",
                  })),
                );
              continue;
            }
            if (version.stamp === before.file.version) {
              if (before.externalChange)
                latest.current.tabs.update((state) =>
                  updateTab(state, version.path, (tab) => ({
                    ...tab,
                    externalChange: undefined,
                  })),
                );
              continue;
            }
            if (
              previous === version.stamp &&
              before.externalChange !== "deleted"
            )
              continue;
            if (isDirty(before) && !before.file.version.startsWith("{")) {
              latest.current.tabs.update((state) =>
                updateTab(state, version.path, (tab) => ({
                  ...tab,
                  externalChange: "modified",
                })),
              );
              continue;
            }
            try {
              const read = await execute<{
                result?: FileData & { type: string };
              }>("read", { path: version.path });
              if (!alive || read.result?.type !== "file") continue;
              const file = read.result;
              latest.current.tabs.update((state) =>
                updateTab(state, version.path, (tab) => {
                  if (tab.file !== before.file) return tab;
                  if (isDirty(tab))
                    return {
                      ...tab,
                      externalChange:
                        file.version !== tab.file.version
                          ? "modified"
                          : undefined,
                    };
                  return file.version === tab.file.version
                    ? tab.externalChange
                      ? { ...tab, externalChange: undefined }
                      : tab
                    : {
                        ...tab,
                        file,
                        content: file.content,
                        saved: file.content,
                        externalChange: undefined,
                      };
                }),
              );
            } catch (error) {
              if (alive) {
                stamps.delete(version.path);
                console.debug("File synchronization deferred", error);
              }
            }
          }
        }
        if (
          alive &&
          gitPending &&
          latest.current.showGit &&
          Date.now() - lastGit >= 750
        ) {
          gitPending = false;
          lastGit = Date.now();
          try {
            const response = await execute<{
              result?: { type: string; entries: GitEntry[] };
            }>("git-status", {});
            if (
              alive &&
              latest.current.showGit &&
              response.result?.type === "git-status"
            )
              latest.current.setGit(response.result.entries);
          } catch (error) {
            if (alive) {
              latest.current.setGit([]);
              console.debug("Git synchronization deferred", error);
            }
          }
        }
        if (!latest.current.showGit) gitPending = false;
      } catch (error) {
        if (alive) console.warn("File synchronization failed", error);
      } finally {
        running = false;
        if (alive && (full || paths.size || gitPending)) schedule();
      }
    };
    const watch = async () => {
      while (alive) {
        try {
          const response = await execute<{
            changes?: {
              cursor: string;
              paths: string[];
              reset: boolean;
              mode: "native" | "poll";
            };
          }>("watch", { ...(cursor ? { cursor } : {}) });
          if (!alive) return;
          if (!response.changes)
            throw new Error("File change subscription unavailable");
          const batch = response.changes;
          cursor = batch.cursor;
          warned = false;
          if (
            batch.reset ||
            batch.paths.some(
              (path) => !path || path === ".gitignore" || path === ".ignore",
            )
          )
            full = true;
          for (const path of batch.paths) paths.add(path);
          if (batch.reset || batch.paths.length || Date.now() - lastGit > 15000)
            gitPending = latest.current.showGit;
          if (full || paths.size || gitPending) schedule();
        } catch (error) {
          if (!alive) return;
          console.warn("File change subscription failed", error);
          if (!warned) {
            warned = true;
            void options.api.toast
              .show({
                level: "error",
                text: latest.current.zh
                  ? "自动更新暂不可用，可手动刷新"
                  : "Live updates unavailable. Refresh manually.",
              })
              .catch(() => {});
          }
          cursor = undefined;
          await new Promise<void>((resolve) => {
            wakeRetry = resolve;
            retry = setTimeout(resolve, 2500);
          });
        }
      }
    };
    const focus = () => {
      if (document.visibilityState !== "hidden") changed();
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    void watch();
    schedule();
    return () => {
      alive = false;
      notify.current = () => {};
      clearTimeout(timer);
      clearTimeout(retry);
      wakeRetry?.();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [options.api, options.active]);
}
