import { useEffect, useRef } from "react";
import type { PanelWorkspaceApi, PluginFrontendApi } from "@yomni/contracts";
import type { FileTab, TabsState } from "./file-tabs";
import { applyDiskSnapshot } from "./file-conflict";

type SavedFile = {
  scroll?: FileTab["scroll"];
  path: string;
  preview: boolean;
  draft?: string;
  saved?: string;
  version?: string;
};
type Checkpoint = { files: SavedFile[]; selected?: string; multiple: boolean };
export function restoredFiles(workspace?: PanelWorkspaceApi): {
  state: TabsState;
  multiple?: boolean;
} {
  const restored = workspace?.restored;
  if (restored?.version !== 1) return { state: { tabs: [] } };
  const data = restored.data as Checkpoint;
  if (!Array.isArray(data?.files)) return { state: { tabs: [] } };
  const seen = new Set<string>();
  const tabs: FileTab[] = data.files.slice(0, 60).flatMap((item) => {
    if (!item || typeof item.path !== "string" || seen.has(item.path))
      return [];
    seen.add(item.path);
    return [
      {
        file: { path: item.path, content: "", version: "", size: 0 },
        content: "",
        saved: "",
        preview: item.preview === true,
        scroll: item.scroll,
        restore: item,
      },
    ];
  });
  return {
    state: {
      tabs,
      selected: tabs.some((tab) => tab.file.path === data.selected)
        ? data.selected
        : tabs[0]?.file.path,
    },
    multiple: data.multiple !== false,
  };
}
export function useWorkspaceFiles(
  api: Pick<PluginFrontendApi, "command" | "toast"> & {
    workspace?: PanelWorkspaceApi;
  },
  state: TabsState,
  update: (change: (state: TabsState) => TabsState) => void,
  active: boolean,
  multiple: boolean,
  locale: string,
  resourcePath: string | undefined,
) {
  const selected = state.tabs.find((tab) => tab.file.path === state.selected);
  const generation = useRef(0);
  const saveRef = useRef<() => void>(() => {});
  const saveFailed = useRef(false);
  const visible = useRef(active);
  visible.current = active;
  useEffect(() => {
    const save = () => {
      if (visible.current) saveRef.current();
    };
    window.addEventListener("pagehide", save);
    return () => {
      save();
      window.removeEventListener("pagehide", save);
    };
  }, []);
  useEffect(() => {
    if (!active || !selected?.restore) return;
    const request = ++generation.current;
    let alive = true;
    void api.command
      .execute<{ result?: { type: string } & FileTab["file"] }>(
        "yomni.file-manager.read",
        { path: selected.file.path },
      )
      .then(({ result }) => {
        if (!alive || request !== generation.current || result?.type !== "file")
          return;
        const file = result;
        update((current) => ({
          ...current,
          tabs: current.tabs.map((tab) => {
            if (tab !== selected) return tab;
            const draft = tab.restore!;
            // Preserve the original version for the existing compare-and-save conflict check.
            return typeof draft.draft === "string" &&
              typeof draft.saved === "string" &&
              typeof draft.version === "string"
              ? applyDiskSnapshot(
                  {
                    file: {
                      ...file,
                      version: draft.version,
                      content: draft.saved,
                    },
                    content: draft.draft,
                    saved: draft.saved,
                    preview: tab.preview,
                    scroll: tab.scroll,
                    location: tab.location,
                  },
                  file,
                )
              : {
                  file,
                  content: file.content,
                  saved: file.content,
                  preview: tab.preview,
                  scroll: tab.scroll,
                  location: tab.location,
                };
          }),
        }));
      })
      .catch((error) => {
        if (!alive) return;
        console.error("File workspace restore failed", error);
        void api.toast.show({
          text: locale.startsWith("zh")
            ? "�޷��ָ��ļ�"
            : "Could not restore file",
          level: "error",
        });
      });
    return () => {
      alive = false;
    };
  }, [api, active, selected, update, locale]);
  useEffect(() => {
    api.workspace?.updateMetadata({
      title: resourcePath?.split(/[\\/]/).pop(),
      dirty: state.tabs.some(
        (tab) => tab.content !== tab.saved || tab.restore?.draft !== undefined,
      ),
    });
    saveRef.current = () => {
      try {
        api.workspace?.saveState({
          version: 1,
          data: {
            multiple,
            selected: state.selected,
            files: state.tabs.map((tab): SavedFile =>
              tab.restore
                ? { ...tab.restore, preview: tab.preview, scroll: tab.scroll }
                : {
                    path: tab.file.path,
                    preview: tab.preview,
                    scroll: tab.scroll,
                    ...(tab.content !== tab.saved
                      ? {
                          draft: tab.content,
                          saved: tab.saved,
                          version: tab.file.version,
                        }
                      : {}),
                  },
            ),
          },
        });
        saveFailed.current = false;
      } catch (error) {
        console.error("File workspace checkpoint failed", error);
        if (!saveFailed.current)
          void api.toast
            .show({
              level: "error",
              text: locale.startsWith("zh")
                ? "�޷����湤����״̬"
                : "Could not save workspace state",
            })
            .catch(() => {});
        saveFailed.current = true;
      }
    };
    if (!active) {
      saveRef.current();
      return;
    }
    const timer = setTimeout(() => saveRef.current(), 150);
    return () => clearTimeout(timer);
  }, [api, state, multiple, resourcePath, active]);
}
