import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { FileTree, useFileTree } from "@pierre/trees/react";
import {
  prepareFileTreeInput,
  type ContextMenuItem as FileTreeContextMenuItem,
  type GitStatusEntry,
} from "@pierre/trees";
import { scrollbarShadowStyles } from "./scrollbar-shadow-styles.js";
import { pierreFileIcons } from "./pierre-media-icons.js";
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
  /** Reveal and expand a directory without resetting other expanded branches. */
  reveal?: { path: string; revision: number };
  cutPaths?: readonly string[];
  theme?: "light" | "dark";
  label?: string;
  initiallyOpen?: boolean;
  /** Allow directory selection to navigate collections such as bookmark folders. */
  selectDirectories?: boolean;
  /** Select directory rows; reserve expansion for their chevron and arrow keys. */
  directoryClickBehavior?: "select" | "toggle";
  flattenEmptyDirectories?: boolean;
  gitStatus?: readonly GitStatusEntry[];
  canMutate?: boolean;
  onMove?(moves: readonly { from: string; to: string }[]): Promise<void>;
  onError?(error: unknown): void;
  onOpen(path: string): void | Promise<void>;
  onExpand?(path: string): void;
  onContextMenu?(
    item: FileTreeContextMenuItem,
    anchor: HTMLElement | { x: number; y: number },
  ): void;
}

/** A presentation adapter only. Loading, commands and authorization stay with callers. */
export function FileTreeView(props: FileTreeViewProps) {
  const savedExpansion = useRef<readonly string[]>([]);
  return (
    <FileTreeModelView
      key={String(!!props.flattenEmptyDirectories)}
      {...props}
      savedExpansion={savedExpansion}
    />
  );
}
function FileTreeModelView(
  props: FileTreeViewProps & { savedExpansion: { current: readonly string[] } },
) {
  const host = useRef<HTMLDivElement>(null);
  const cutStyle = useRef<HTMLStyleElement | undefined>(undefined);
  const cutKey = JSON.stringify(props.cutPaths ?? []);
  useEffect(() => {
    const container = host.current?.querySelector("file-tree-container");
    const root = container?.shadowRoot;
    if (!root) return;
    const style = cutStyle.current ?? document.createElement("style");
    cutStyle.current = style;
    const selectors = (props.cutPaths ?? []).flatMap((path) => {
      const escaped = CSS.escape(treePath(path));
      return [
        `[data-item-path="${escaped}"] [data-item-section="icon"]`,
        `[data-item-path="${escaped}"] [data-item-section="content"]`,
        `[data-item-path^="${escaped}/"] [data-item-section="icon"]`,
        `[data-item-path^="${escaped}/"] [data-item-section="content"]`,
      ];
    });
    style.textContent = selectors.length
      ? selectors.join(",") + "{opacity:.45}"
      : "";
    if (style.parentNode !== root) root.appendChild(style);
    return () => {
      style.remove();
    };
  }, [cutKey]);
  const latest = useRef(props);
  latest.current = props;
  const byPath = useMemo(
    () => new Map(props.entries.map((entry) => [treePath(entry.path), entry])),
    [props.entries],
  );
  const currentEntries = useRef(byPath);
  currentEntries.current = byPath;
  const syncing = useRef(false);
  const opening = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  const restoreFrame = useRef<number | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (restoreFrame.current !== undefined)
        cancelAnimationFrame(restoreFrame.current);
    };
  }, []);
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
        { flattenEmptyDirectories: props.flattenEmptyDirectories ?? false },
      ),
    [props.entries, props.flattenEmptyDirectories],
  );
  const pendingMutation = useRef(false);
  const resetAfterMutation = useRef(() => {});
  const persistMove = async (
    moves: readonly { from: string; to: string }[],
  ) => {
    if (pendingMutation.current) return;
    pendingMutation.current = true;
    resetAfterMutation.current();
    try {
      await latest.current.onMove?.(moves);
    } catch (error) {
      if (mounted.current) latest.current.onError?.(error);
    } finally {
      pendingMutation.current = false;
      if (mounted.current) resetAfterMutation.current();
    }
  };
  const { model } = useFileTree({
    preparedInput,
    initialExpansion: props.initiallyOpen ? "open" : "closed",
    initialExpandedPaths: props.savedExpansion.current.length
      ? props.savedExpansion.current
      : undefined,
    flattenEmptyDirectories: props.flattenEmptyDirectories ?? false,
    density: "default",
    search: false,
    renaming: {
      canRename: () =>
        !!latest.current.onMove &&
        !!latest.current.canMutate &&
        !pendingMutation.current,
      onRename: (event) => {
        void persistMove([
          {
            from: treePath(event.sourcePath),
            to: treePath(event.destinationPath),
          },
        ]);
      },
      onError: (error) => latest.current.onError?.(error),
    },
    dragAndDrop: {
      canDrag: () =>
        !!latest.current.onMove &&
        !!latest.current.canMutate &&
        !pendingMutation.current,
      canDrop: () => !!latest.current.canMutate && !pendingMutation.current,
      onDropComplete: (event) => {
        const directory = treePath(event.target.directoryPath ?? "");
        void persistMove(
          event.draggedPaths.map((path) => ({
            from: treePath(path),
            to: [directory, treePath(path).split("/").at(-1)!]
              .filter(Boolean)
              .join("/"),
          })),
        );
      },
      onDropError: (error) => latest.current.onError?.(error),
    },
    icons: pierreFileIcons,
    unsafeCSS: scrollbarShadowStyles,
    onSelectionChange: (paths) => {
      if (syncing.current) return;
      const rawPath = paths.at(-1);
      const path = rawPath ? treePath(rawPath) : undefined;
      if (
        path &&
        currentEntries.current.has(path) &&
        (latest.current.selectDirectories ||
          currentEntries.current.get(path)?.kind !== "directory") &&
        path !== treePath(latest.current.selected ?? "") &&
        opening.current !== path
      ) {
        opening.current = path;
        // Let the caller commit the selected path before reconciling controlled
        // selection. Restoring synchronously fights React and can loop on local navigation.
        void Promise.resolve(
          latest.current.onOpen(currentEntries.current.get(path)!.path),
        )
          .catch((error) => latest.current.onError?.(error))
          .finally(() => {
            if (!mounted.current) return;
            if (restoreFrame.current !== undefined)
              cancelAnimationFrame(restoreFrame.current);
            restoreFrame.current = requestAnimationFrame(() => {
              opening.current = undefined;
              restoreSelection.current();
            });
          });
      }
    },
    renderRowDecoration: ({ item }) => {
      const entry = currentEntries.current.get(item.path);
      if (entry?.added === undefined && entry?.removed === undefined)
        return null;
      return {
        text: "",
        parts: [
          { text: `+${entry.added ?? 0}`, color: "var(--yomni-success, #248354)" },
          {
            text: ` −${entry.removed ?? 0}`,
            color: "var(--yomni-danger, #c34e54)",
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
        if (treePath(path) !== selected) model.getItem(path)?.deselect();
      if (selected) {
        const modelPath =
          currentEntries.current.get(selected)?.kind === "directory"
            ? `${selected}/`
            : selected;
        const item = model.getItem(modelPath);
        if (item && !item.isSelected()) item.select();
      }
    } finally {
      syncing.current = false;
    }
  };
  resetAfterMutation.current = () => {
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
  };
  useEffect(() => resetAfterMutation.current(), [model, preparedInput]);
  useEffect(() => {
    model.setGitStatus(props.gitStatus ?? []);
  }, [model, props.gitStatus]);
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
        props.savedExpansion.current = [...next];
      }),
    [model],
  );
  useEffect(() => {
    if (!props.reveal) return;
    const parts = treePath(props.reveal.path).split("/");
    for (let index = 1; index <= parts.length; index++) {
      const item = model.getItem(parts.slice(0, index).join("/") + "/");
      if (item && "expand" in item && !item.isExpanded()) item.expand();
    }
    model.scrollToPath(treePath(props.reveal.path) + "/", {
      offset: "nearest",
    });
  }, [model, props.reveal]);
  useEffect(() => {
    restoreSelection.current();
    if (props.selected) {
      const selected = treePath(props.selected);
      model.scrollToPath(
        currentEntries.current.get(selected)?.kind === "directory"
          ? `${selected}/`
          : selected,
        { offset: "nearest" },
      );
    }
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
    <div ref={host} style={{ height: "100%", minHeight: 0 }}>
      <FileTree
        model={model}
        aria-label={props.label ?? "Files"}
        data-theme={props.theme}
        onClickCapture={(event) => {
          if (props.directoryClickBehavior !== "select") return;
          const elements = event.nativeEvent
            .composedPath()
            .filter(
              (target): target is HTMLElement => target instanceof HTMLElement,
            );
          const row = elements.find((element) =>
            element.hasAttribute("data-item-path"),
          );
          const path = row?.getAttribute("data-item-path");
          if (
            !path ||
            currentEntries.current.get(treePath(path))?.kind !== "directory"
          )
            return;
          if (
            elements.some(
              (element) =>
                element.dataset.itemSection === "action" ||
                element.matches("input, textarea"),
            )
          )
            return;
          const item = model.getItem(path);
          if (!item || !("toggle" in item)) return;
          event.preventDefault();
          event.stopPropagation();
          item.focus();
          if (
            elements.some((element) => element.dataset.itemSection === "icon")
          )
            item.toggle();
          else item.select();
        }}
        onContextMenu={(event) => {
          if (event.defaultPrevented) event.stopPropagation();
        }}
        className="yomni-pierre-file-tree"
        style={
          {
            display: "block",
            height: "100%",
            minHeight: 0,
            colorScheme: "inherit",
            "--trees-bg-override": "var(--yomni-page, var(--bg, transparent))",
            "--trees-fg-override": "var(--yomni-ink, var(--text, inherit))",
            "--trees-fg-muted-override": "var(--yomni-muted, var(--muted))",
            "--trees-bg-muted-override": "var(--yomni-soft, var(--surface))",
            "--trees-focus-ring-width-override": "0px",
            "--trees-focus-ring-color-override": "transparent",
            "--trees-selected-focused-border-color-override": "transparent",
            "--trees-font-family-override": "inherit",
            "--trees-font-size-override": "13px",
            "--trees-padding-inline-override": "0px",
            "--trees-border-radius-override": "7px",
            "--trees-selected-bg-override": "var(--yomni-soft, var(--surface))",
          } as CSSProperties
        }
      />
    </div>
  );
}
