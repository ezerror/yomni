export type FileData = {
  path: string;
  content: string;
  version: string;
  size: number;
  external?: boolean;
  previewKind?: import("../../src/preview-formats").PreviewKind | "unsupported";
  source?: string;
  mimeType?: string;
  readOnly?: boolean;
  deferred?: boolean;
  textPage?: { offset: number; nextOffset: number; eof: boolean };
};
export type FileLocation = {
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  navigationId?: string;
};
export type FileTab = {
  location?: FileLocation;
  conflict?: { disk: FileData };
  editorRevision?: number;
  externalChange?: "modified" | "deleted";
  scroll?: {
    edit?: { top: number; left: number };
    preview?: { top: number; left: number };
  };
  restore?: {
    path: string;
    preview: boolean;
    draft?: string;
    saved?: string;
    version?: string;
  };
  file: FileData;
  content: string;
  saved: string;
  preview: boolean;
};
export type TabsState = { selected?: string; tabs: FileTab[] };
export const initialTabs: TabsState = { tabs: [] };

export function fileTabLabels(paths: readonly string[]) {
  const groups = new Map<string, { path: string; parents: string[] }[]>();
  for (const path of paths) {
    const parents = path.split(/[\\/]/);
    const name = parents.pop() || path;
    const group = groups.get(name) ?? [];
    group.push({ path, parents });
    groups.set(name, group);
  }

  const labels = new Map<string, { name: string; directory?: string }>();
  const suffix = (parents: string[], depth: number) =>
    parents.slice(-depth).join("/") || (parents.length ? "/" : ".");

  for (const [name, group] of groups) {
    for (const entry of group) {
      if (group.length === 1) {
        labels.set(entry.path, { name });
        continue;
      }
      let depth = 1;
      while (
        depth < entry.parents.length &&
        group.some(
          (other) =>
            other !== entry &&
            suffix(other.parents, depth) === suffix(entry.parents, depth),
        )
      ) {
        depth++;
      }
      labels.set(entry.path, { name, directory: suffix(entry.parents, depth) });
    }
  }
  return labels;
}

export const isDirty = (tab: FileTab) =>
  !!tab.conflict ||
  tab.content !== tab.saved ||
  tab.restore?.draft !== undefined;
export function openTab(
  state: TabsState,
  file: FileData,
  multiple: boolean,
  preview = false,
): TabsState {
  const existing = state.tabs.find((t) => t.file.path === file.path);
  // Resource refreshes cannot replace an unsaved editor document.
  const tab =
    existing && (isDirty(existing) || existing.file.version === file.version)
      ? existing
      : {
          file,
          content: file.content,
          saved: file.content,
          preview,
          ...(file.deferred ? { restore: { path: file.path, preview } } : {}),
        };
  return {
    selected: file.path,
    tabs: multiple
      ? existing
        ? state.tabs.map((t) => (t === existing ? tab : t))
        : [...state.tabs, tab]
      : [tab],
  };
}
export function updateTab(
  state: TabsState,
  path: string,
  update: (tab: FileTab) => FileTab,
): TabsState {
  return {
    ...state,
    tabs: state.tabs.map((t) => (t.file.path === path ? update(t) : t)),
  };
}
export function closeTab(state: TabsState, path: string): TabsState {
  const index = state.tabs.findIndex((t) => t.file.path === path);
  const tabs = state.tabs.filter((t) => t.file.path !== path);
  return {
    tabs,
    selected:
      state.selected === path
        ? tabs[Math.min(index, tabs.length - 1)]?.file.path
        : state.selected,
  };
}
export function savedTab(
  state: TabsState,
  path: string,
  version: string,
  submitted: string,
): TabsState {
  return updateTab(state, path, (t) => ({
    ...t,
    saved: submitted,
    conflict: undefined,
    externalChange: undefined,
    file: {
      ...t.file,
      version,
      content: submitted,
      size: new TextEncoder().encode(submitted).length,
    },
  }));
}
export function moveTabs(
  state: TabsState,
  removed: string,
  target?: string,
): TabsState {
  const affected = (path: string) =>
    path === removed || path.startsWith(removed + "/");
  const rename = (path: string) => target + path.slice(removed.length);
  const tabs = state.tabs.flatMap((t) =>
    !affected(t.file.path)
      ? [t]
      : target
        ? [
            {
              ...t,
              file: { ...t.file, path: rename(t.file.path) },
              ...(t.conflict
                ? {
                    conflict: {
                      disk: { ...t.conflict.disk, path: rename(t.file.path) },
                    },
                  }
                : {}),
            },
          ]
        : [],
  );
  return {
    tabs,
    selected:
      state.selected && affected(state.selected)
        ? target
          ? rename(state.selected)
          : tabs[0]?.file.path
        : state.selected,
  };
}

/** A navigation changes the view, never the user's live draft. */
export function openFileLocation(
  state: TabsState,
  file: FileData,
  multiple: boolean,
  preview: boolean,
  location?: FileLocation,
): TabsState {
  const next = openTab(state, file, multiple, preview);
  return location?.line
    ? updateTab(next, file.path, (tab) => ({
        ...tab,
        preview: false,
        location,
        scroll: undefined,
      }))
    : next;
}
