import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { FileTree, useFileTree } from "@pierre/trees/react";
import {
  prepareFileTreeInput,
  type ContextMenuItem as FileTreeContextMenuItem,
} from "@pierre/trees";
import { scrollbarShadowStyles } from "./scrollbar-shadow-styles.js";
const treePath = (path: string) => path.replace(/\\/g, "/").replace(/\/$/, "");

export interface FileTreeEntry {
  path: string;
  kind?: "file" | "directory";
  added?: number;
  removed?: number;
}

export interface FileTreeViewProps {
  entries: readonly FileTreeEntry[];
  selected?: string;
  theme?: "light" | "dark";
  label?: string;
  initiallyOpen?: boolean;
  onOpen(path: string): void;
  onExpand?(path: string): void;
  onContextMenu?(
    item: FileTreeContextMenuItem,
    anchor: HTMLElement | { x: number; y: number },
  ): void;
}

/** A presentation adapter only. Loading, commands and authorization stay with callers. */
export function FileTreeView(props: FileTreeViewProps) {
  const latest = useRef(props);
  latest.current = props;
  const byPath = useMemo(
    () => new Map(props.entries.map((entry) => [treePath(entry.path), entry])),
    [props.entries],
  );
  const currentEntries = useRef(byPath);
  currentEntries.current = byPath;
  const syncing = useRef(false);
  const restoreSelection = useRef(() => {});
  const expanded = useRef(new Set<string>());
  const preparedInput = useMemo(
    () =>
      prepareFileTreeInput(
        props.entries.map((entry) =>
          entry.kind === "directory"
            ? `${treePath(entry.path)}/`
            : treePath(entry.path),
        ),
        { flattenEmptyDirectories: false },
      ),
    [props.entries],
  );
  const { model } = useFileTree({
    preparedInput,
    initialExpansion: props.initiallyOpen ? "open" : "closed",
    flattenEmptyDirectories: false,
    density: "default",
    search: false,
    renaming: false,
    dragAndDrop: false,
    icons: { set: "complete", colored: true },
    unsafeCSS: scrollbarShadowStyles,
    onSelectionChange: (paths) => {
      if (syncing.current) return;
      const path = paths.at(-1);
      if (
        path &&
        currentEntries.current.has(path) &&
        currentEntries.current.get(path)?.kind !== "directory"
      ) {
        latest.current.onOpen(currentEntries.current.get(path)!.path);
        // Selection follows the confirmed open file, including a cancelled dirty-file prompt.
        restoreSelection.current();
      }
    },
    renderRowDecoration: ({ item }) => {
      const entry = currentEntries.current.get(item.path);
      if (entry?.added === undefined && entry?.removed === undefined)
        return null;
      return {
        text: "",
        parts: [
          { text: `+${entry.added ?? 0}`, color: "var(--mu-success, #248354)" },
          {
            text: ` −${entry.removed ?? 0}`,
            color: "var(--mu-danger, #c34e54)",
          },
        ],
      };
    },
  });
  restoreSelection.current = () => {
    syncing.current = true;
    try {
      const selected = latest.current.selected
        ? treePath(latest.current.selected)
        : undefined;
      for (const path of model.getSelectedPaths())
        if (path !== selected) model.getItem(path)?.deselect();
      if (selected) {
        const item = model.getItem(selected);
        if (item && !item.isSelected()) item.select();
      }
    } finally {
      syncing.current = false;
    }
  };
  useEffect(() => {
    syncing.current = true;
    try {
      const openPaths = model
        .getVisibleRows(0, model.getVisibleCount())
        .filter((row) => row.kind === "directory" && row.isExpanded)
        .map((row) => row.path);
      model.resetPaths({ preparedInput, initialExpandedPaths: openPaths });
    } finally {
      syncing.current = false;
    }
  }, [model, preparedInput]);
  useEffect(
    () =>
      model.subscribe(() => {
        const next = new Set<string>();
        for (const row of model.getVisibleRows(0, model.getVisibleCount())) {
          if (row.kind !== "directory" || !row.isExpanded) continue;
          next.add(row.path);
          if (!expanded.current.has(row.path)) {
            const path = treePath(row.path);
            latest.current.onExpand?.(
              currentEntries.current.get(path)?.path ?? path,
            );
          }
        }
        expanded.current = next;
      }),
    [model],
  );
  useEffect(() => {
    restoreSelection.current();
    if (props.selected)
      model.scrollToPath(treePath(props.selected), { offset: "nearest" });
  }, [model, preparedInput, props.selected]);
  const contextMenu = useMemo(
    () =>
      props.onContextMenu
        ? (
            item: FileTreeContextMenuItem,
            context: {
              anchorElement: HTMLElement;
              anchorRect: {
                x: number;
                y: number;
                width: number;
                height: number;
              };
              close(options?: { restoreFocus?: boolean }): void;
            },
          ) => {
            context.close({ restoreFocus: false });
            const rect = context.anchorRect;
            const path = treePath(item.path);
            latest.current.onContextMenu?.(
              { ...item, path: currentEntries.current.get(path)?.path ?? path },
              rect.width === 0 && rect.height === 0
                ? { x: rect.x, y: rect.y }
                : context.anchorElement,
            );
          }
        : undefined,
    [!!props.onContextMenu],
  );
  useEffect(() => {
    model.setComposition(
      contextMenu
        ? {
            contextMenu: {
              enabled: true,
              triggerMode: "both",
              buttonVisibility: "when-needed",
              onOpen: contextMenu,
            },
          }
        : undefined,
    );
  }, [model, contextMenu]);
  return (
    <FileTree
      model={model}
      aria-label={props.label ?? "Files"}
      data-theme={props.theme}
      onContextMenu={(event) => {
        if (event.defaultPrevented) event.stopPropagation();
      }}
      className="mu-pierre-file-tree"
      style={
        {
          display: "block",
          height: "100%",
          minHeight: 0,
          colorScheme: "inherit",
          "--trees-bg-override": "var(--mu-page, var(--bg, transparent))",
          "--trees-fg-override": "var(--mu-ink, var(--text, inherit))",
          "--trees-fg-muted-override": "var(--mu-muted, var(--muted))",
          "--trees-font-family-override": "inherit",
          "--trees-font-size-override": "13px",
          "--trees-padding-inline-override": "0px",
          "--trees-border-radius-override": "7px",
          "--trees-selected-bg-override": "var(--mu-soft, var(--surface))",
        } as CSSProperties
      }
    />
  );
}
