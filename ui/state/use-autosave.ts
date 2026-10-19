import { useEffect, useRef } from "react";
import type { FileTab, TabsState } from "./file-tabs";

type Options = {
  active: boolean;
  state: TabsState;
  current: { current: TabsState };
  isBusy(): boolean;
  save(tab: FileTab): Promise<boolean | undefined>;
};
const writableDraft = (tab: FileTab) =>
  !tab.restore &&
  !tab.conflict &&
  !tab.file.readOnly &&
  !tab.file.external &&
  !tab.file.previewKind &&
  !tab.file.textPage &&
  tab.externalChange !== "deleted" &&
  tab.content !== tab.saved;

/** Per-file debounce; only one write runs at a time through the existing save command. */
export function useAutosave(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const sync = useRef<() => void>(() => {});
  useEffect(() => {
    if (!options.active) return;
    let alive = true,
      running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Map<
      string,
      { content: string; version: string; due: number; failed: boolean }
    >();
    const schedule = () => {
      clearTimeout(timer);
      if (!alive || running) return;
      const due = [...pending.values()]
        .filter((item) => !item.failed)
        .map((item) => item.due);
      if (due.length)
        timer = setTimeout(
          () => void drain(),
          Math.max(0, Math.min(...due) - Date.now()),
        );
    };
    const synchronize = () => {
      const paths = new Set<string>();
      for (const tab of latest.current.current.current.tabs) {
        if (!writableDraft(tab)) continue;
        paths.add(tab.file.path);
        const before = pending.get(tab.file.path);
        if (
          !before ||
          before.content !== tab.content ||
          before.version !== tab.file.version
        )
          pending.set(tab.file.path, {
            content: tab.content,
            version: tab.file.version,
            due:
              before?.content === tab.content ? before.due : Date.now() + 3000,
            failed: false,
          });
      }
      for (const path of pending.keys())
        if (!paths.has(path)) pending.delete(path);
      schedule();
    };
    const drain = async () => {
      if (!alive) return;
      if (latest.current.isBusy()) {
        timer = setTimeout(() => void drain(), 100);
        return;
      }
      const entry = [...pending].find(
        ([, item]) => !item.failed && item.due <= Date.now(),
      );
      if (!entry) {
        schedule();
        return;
      }
      const [path, item] = entry;
      const tab = latest.current.current.current.tabs.find(
        (tab) => tab.file.path === path,
      );
      if (
        !tab ||
        !writableDraft(tab) ||
        tab.content !== item.content ||
        tab.file.version !== item.version
      ) {
        synchronize();
        return;
      }
      running = true;
      try {
        const saved = await latest.current.save(tab);
        if (alive && !saved && pending.get(path) === item) item.failed = true;
      } catch (error) {
        console.error("Automatic file save failed", error);
        if (alive && pending.get(path) === item) item.failed = true;
      } finally {
        running = false;
        if (alive) synchronize();
      }
    };
    sync.current = synchronize;
    synchronize();
    return () => {
      alive = false;
      clearTimeout(timer);
      pending.clear();
      sync.current = () => {};
    };
  }, [options.active]);
  useEffect(() => sync.current(), [options.state]);
}
