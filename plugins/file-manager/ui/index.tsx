import { CapsuleGroup, CapsuleButton } from "@yomni/ui";
import { FileOpenControl, type OpenAction } from "./FileOpenControl";
import { useAutosave } from "./state/use-autosave";
import { useFileContextActions } from "./state/use-file-context-actions";
import { useDefaultApplication } from "./state/use-default-application";
import { isSaveConflict, saveErrorText } from "./state/save-error";
import {
  applyDiskSnapshot,
  resolveConflict,
  type ConflictAction,
} from "./state/file-conflict";
import { conflictText } from "./state/conflict-messages";
import { useLiveFiles } from "./state/use-live-files";
import { restoredFiles, useWorkspaceFiles } from "./state/workspace-files";
import type { PanelWorkspaceApi } from "@yomni/contracts";
import { useSlots } from "@yomni/plugin-sdk/slot-react";
import { resolveMenuInput } from "@yomni/plugin-sdk/slots";
import React from "react";
import type { PluginFrontendApi, PluginSurfaceSnapshot } from "@yomni/contracts";
import { fileActionErrorText } from "./state/action-error";
import { TabActionsMenu } from "./TabActionsMenu";
import { FileActionsMenu } from "./FileActionsMenu";
import { Menu, Tooltip, type MenuItem } from "@yomni/ui";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { FileBreadcrumbs } from "./FileBreadcrumbs";
import { FilePane } from "./FilePane";
import { documentReaders, type ReaderHost } from "./preview/document-readers";
import { selectionDraft, type FileSelection } from "./editor/selection-draft";
import type { ComposerDraftEditResult } from "@yomni/contracts/composer-drafts";
import { hasRichPreview } from "./RichTextPreview";
import { useFileTabs } from "./state/use-file-tabs";
import {
  openTab,
  openFileLocation,
  closeTab,
  savedTab,
  moveTabs,
  updateTab,
  isDirty,
  type FileData,
  type FileTab,
} from "./state/file-tabs";

import {
  PanelsTopLeft as TabsIcon,
  Network as TreeStructureIcon,
  GitBranch as GitBranchIcon,
  Code2,
  FileText,
  Folder,
  Pencil,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Trash2,
  Ellipsis as More,
  X,
} from "@yomni/ui/icons";
import {
  PierreFileIcon as FileTypeIcon,
  FileTreeView,
  filePathLabels,
} from "@yomni/ui/files";

const MIN_EDITOR_WIDTH = 300;
const MIN_TREE_WIDTH = 170;
const TREE_RESIZER_WIDTH = 5;
const MIN_SPLIT_WIDTH = MIN_EDITOR_WIDTH + MIN_TREE_WIDTH + TREE_RESIZER_WIDTH;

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
type Result =
  | { type: "git-status"; entries: GitEntry[] }
  | { type: "listing"; path: string; entries: Entry[] }
  | {
      type: "search";
      query: string;
      entries: Entry[];
      scanned: number;
      truncated: boolean;
    }
  | ({ type: "file" } & FileData)
  | {
      type: "changed";
      path?: string;
      removed?: string;
      parent: string;
      entries: Entry[];
      version?: string;
    };
type Data = {
  rootName: string;
  workspaceRequired?: boolean;
  allowPluginMenu?: boolean;
  menuBasePath?: string;
  rootError?: string;
  resourceError?: string;
  canOpenExternally?: boolean;
  rootEntries?: Entry[];
  result?: Result;
  resourceFile?: FileData;
  resourceLocation?: import("./state/file-tabs").FileLocation;
  openers?: { id: string; label: string }[];
};
type ContextMenu = {
  entry?: Entry;
  x: number;
  y: number;
  anchor?: HTMLElement;
};
type TreeDrag = {
  active: boolean;
  startX: number;
  x: number;
  target: "left" | "right";
  dockSpan: number;
};
const isMarkdown = hasRichPreview;
const parentOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const formatSize = (size = 0) =>
  size < 1024
    ? `${size} B`
    : size < 1024 ** 2
      ? `${(size / 1024).toFixed(1)} KiB`
      : `${(size / 1024 ** 2).toFixed(1)} MiB`;

function TypeIcon({ entry, open = false }: { entry: Entry; open?: boolean }) {
  return (
    <FileTypeIcon
      path={entry.path || entry.name}
      kind={entry.kind}
      open={open}
    />
  );
}

export default function App({
  api,
  snapshot,
  active,
}: {
  api: Pick<
    PluginFrontendApi,
    "command" | "slots" | "dialog" | "toast" | "copyText"
  > & ReaderHost & {
    services?: PluginFrontendApi["services"];
    workspace?: PanelWorkspaceApi;
  };
  snapshot: PluginSurfaceSnapshot;
  active: boolean;
}) {
  const readers = React.useMemo(() => documentReaders(api), [api]);
  const data = snapshot?.view.data as Data | undefined;
  const zh = snapshot?.locale.startsWith("zh") ?? true;
  const workspaceRequired = data?.workspaceRequired === true;
  const [recoveredRoot, setRecoveredRoot] = useState<Data>();
  const rootError = recoveredRoot === data ? undefined : data?.rootError;
  const [flatten, setFlatten] = useState(true);
  const [showGit, setShowGit] = useState(false);
  const [gitEntries, setGitEntries] = useState<GitEntry[]>([]);
  const [tree, setTree] = useState<Record<string, Entry[]>>({});
  const [restored] = useState(() => restoredFiles(api.workspace));
  const tabs = useFileTabs(restored.state);
  const [multiple, setMultiple] = useState(() => {
    if (restored.multiple !== undefined) return restored.multiple;
    try {
      return localStorage.getItem("yomni.file-manager.multiple-tabs") !== "false";
    } catch {
      return true;
    }
  });
  useWorkspaceFiles(
    api,
    tabs.state,
    tabs.update,
    active && !workspaceRequired,
    multiple,
    snapshot.locale,
    data?.resourceFile?.path,
  );
  const selectedTab = tabs.state.tabs.find(
    (t) => t.file.path === tabs.state.selected,
  );
  const file = selectedTab?.file;
  const content = selectedTab?.content ?? "";
  const saved = selectedTab?.saved ?? "";
  const preview = selectedTab?.preview ?? false;
  const setPreview = (value: boolean) => {
    if (file)
      tabs.update((s) =>
        updateTab(s, file.path, (t) => ({ ...t, preview: value })),
      );
  };
  const readSequence = useRef(0);
  const pendingReads = useRef(new Map<string, Promise<{ result?: Result }>>());
  const [collapsed, setCollapsed] = useState(false);
  const [compact, setCompact] = useState(false);
  const [compactTreeOpen, setCompactTreeOpen] = useState(false);
  const showTree =
    !file?.external && (compact ? !file || compactTreeOpen : !collapsed);
  const treeId = useId();
  const treeToggle = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const operations = useRef(0);
  const savingPaths = useRef(new Map<string, number>());
  useLiveFiles({
    api,
    active: active && !workspaceRequired && !rootError,
    busy,
    tree,
    tabs,
    showGit,
    setTree,
    setGit: setGitEntries,
    zh,
  });
  const [query, setQuery] = useState("");
  const [searchScope, setSearchScope] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchResult, setSearchResult] =
    useState<Extract<Result, { type: "search" }>>();
  const [tabMenu, setTabMenu] = useState<{
    path: string;
    x: number;
    y: number;
  }>();
  const [contextMenu, setContextMenu] = useState<ContextMenu>();
  const fileMenuActive =
    active &&
    !!contextMenu &&
    contextMenu.entry?.kind === "file" &&
    data?.allowPluginMenu !== false;
  const fileSlot = useSlots({
    api,
    slot: "yomni.file-manager.ui.file.menu",
    context: {
      file: {
        relativePath: [data?.menuBasePath, contextMenu?.entry?.path]
          .filter(Boolean)
          .join("/"),
      },
    },
    active: fileMenuActive,
  });
  const [treeSide, setTreeSide] = useState<"left" | "right">("right");
  const [treeWidth, setTreeWidth] = useState(260);
  const [treeDrag, setTreeDrag] = useState<TreeDrag>();
  const [treeSettling, setTreeSettling] = useState(false);
  const treeDragRef = useRef<TreeDrag | undefined>(undefined);
  const treeHoldTimer = useRef<number | undefined>(undefined);
  const defaultApp = useDefaultApplication(
    api,
    file?.path,
    active && data?.canOpenExternally !== false,
    file && !file.external ? tree[parentOf(file.path)] : undefined,
  );
  const shellRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!active || !shell) return;
    const measure = () => {
      const width = shell.clientWidth;
      if (!width) return;
      const next = width < MIN_SPLIT_WIDTH;
      setCompact(next);
      if (!next) setCompactTreeOpen(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [active, workspaceRequired]);
  const findFile = () => {
    if (compact) setCompactTreeOpen(true);
    else setCollapsed(false);
    requestAnimationFrame(() => searchInput.current?.focus());
  };
  const returnToEditor = () => {
    setCompactTreeOpen(false);
    requestAnimationFrame(() => treeToggle.current?.focus());
  };
  const dirty = !!file && content !== saved;
  const activeBinding = useRef(true);
  const bindingRevision = useRef(0);
  const reportError = useCallback(
    (error: unknown, action = "failed") => {
      console.error("File manager operation failed", { action, error });
      if (!activeBinding.current) return;
      void api.toast
        .show({
          text: fileActionErrorText(error, snapshot.locale, action),
          level: "error",
        })
        .catch((error) => console.error("File manager toast failed", error));
    },
    [api, snapshot.locale],
  );
  const copyText = useCallback(
    async (text: string) => {
      await api.copyText(text);
      void api.toast
        .show({
          text: zh ? "已复制整个文件" : "Entire file copied",
          level: "success",
        })
        .catch(() => {});
    },
    [api, zh],
  );
  const quoteSelection = useCallback(
    async (path: string, selection: FileSelection) => {
      if (!api.services || !selection.text.trim()) return false;
      const limit = 96_000;
      const source = [data?.menuBasePath, path].filter(Boolean).join("/");
      const text =
        selection.text.length <= limit
          ? selectionDraft(source, selection)
          : undefined;
      if (!text || text.length > limit) {
        await api.toast
          .show({
            text: zh
              ? "选区太长，请选择较短的片段。"
              : "Choose a shorter selection.",
            level: "error",
          })
          .catch(() => {});
        return false;
      }
      try {
        const result = await api.services.call<ComposerDraftEditResult>(
          "composerDraftEdits",
          "apply",
          { text },
        );
        return result.status === "staged";
      } catch (error) {
        reportError(error, "quote-selection");
        return false;
      }
    },
    [api, data?.menuBasePath, reportError, zh],
  );
  useEffect(() => {
    if (fileMenuActive && fileSlot.error) reportError(fileSlot.error);
  }, [fileMenuActive, fileSlot.error, reportError]);
  useEffect(() => {
    if (data?.rootError)
      console.error("File manager directory unavailable", data.rootError);
    if (data?.resourceError)
      console.error("File manager resource unavailable", data.resourceError);
  }, [data?.rootError, data?.resourceError]);
  useEffect(() => {
    activeBinding.current = active;
    operations.current = 0;
    savingPaths.current.clear();
    setBusy(false);
    setTabMenu(undefined);
    ++bindingRevision.current;
    ++readSequence.current;
    pendingReads.current.clear();
    return () => {
      activeBinding.current = false;
      ++bindingRevision.current;
      ++readSequence.current;
    };
  }, [active]);
  const reportedResourceError = useRef<string | undefined>(undefined);
  useEffect(() => {
    const error = data?.resourceError;
    if (!error) {
      reportedResourceError.current = undefined;
      return;
    }
    if (reportedResourceError.current === error) return;
    reportedResourceError.current = error;
    if (active) reportError(error, "preview");
  }, [active, data?.resourceError, reportError]);
  const openLinkedFile = useCallback(
    async (path: string, href: string) => {
      if (!activeBinding.current) return;
      const revision = bindingRevision.current;
      const sequence = ++readSequence.current;
      try {
        if (/^(?:https?:|\/\/)/i.test(href)) {
          if (!(await api.command.isAvailable("yomni.host.browser.open")))
            throw new Error(
              zh ? "没有可用的浏览器提供者" : "No browser provider available",
            );
          if (!activeBinding.current || revision !== bindingRevision.current)
            return;
          await api.command.execute<{ opened: boolean }>(
            "yomni.host.browser.open",
            {
              url: href,
            },
          );
          // A rejected/dismissed delegation is a normal cancellation.
          return;
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(href))
          throw new Error(zh ? "不支持此链接类型" : "Unsupported link type");
        if (!(await api.command.isAvailable("yomni.files.open")))
          throw new Error(
            zh ? "没有可用的文件打开方式" : "No file opener available",
          );
        if (!activeBinding.current || revision !== bindingRevision.current)
          return;
        const response = await api.command.execute<{ result?: Result }>(
          "yomni.file-manager.follow-link",
          { path, href, multiple },
        );
        if (
          !activeBinding.current ||
          revision !== bindingRevision.current ||
          sequence !== readSequence.current
        )
          return;
        if (response?.result?.type === "file") {
          const opened = response.result;
          tabs.update((s) => openTab(s, opened, true, isMarkdown(opened.path)));
        }
      } catch (error) {
        if (activeBinding.current && revision === bindingRevision.current)
          reportError(error, "link");
      }
    },
    [api, multiple, zh, tabs.update, reportError],
  );
  const beginTreeDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      compact ||
      !shellRef.current ||
      (event.target as HTMLElement).closest("button, input")
    )
      return;
    const header = event.currentTarget;
    const pointerId = event.pointerId;
    const bounds = shellRef.current.getBoundingClientRect();
    const initial: TreeDrag = {
      active: false,
      startX: event.clientX,
      x: event.clientX,
      target: treeSide,
      dockSpan: Math.max(
        0,
        bounds.width -
          (header.parentElement?.offsetWidth ?? treeWidth) -
          TREE_RESIZER_WIDTH,
      ),
    };
    treeDragRef.current = initial;
    header.setPointerCapture(pointerId);
    const activate = () => {
      const current = treeDragRef.current;
      if (!current || current.active) return;
      const active = { ...current, active: true };
      treeDragRef.current = active;
      setTreeDrag(active);
    };
    treeHoldTimer.current = window.setTimeout(activate, 180);
    const move = (next: PointerEvent) => {
      const current = treeDragRef.current;
      if (!current) return;
      if (!current.active && Math.abs(next.clientX - current.startX) > 6)
        activate();
      const updated = {
        ...(treeDragRef.current || current),
        x: next.clientX,
        target:
          next.clientX < bounds.left + bounds.width / 2
            ? ("left" as const)
            : ("right" as const),
      };
      treeDragRef.current = updated;
      if (updated.active) setTreeDrag(updated);
    };
    const end = () => {
      window.clearTimeout(treeHoldTimer.current);
      const current = treeDragRef.current;
      treeDragRef.current = undefined;
      setTreeDrag(undefined);
      if (header.hasPointerCapture(pointerId))
        header.releasePointerCapture(pointerId);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      if (current?.active && current.target !== treeSide) {
        setTreeSide(current.target);
        setTreeSettling(true);
        window.setTimeout(() => setTreeSettling(false), 320);
      }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end, { once: true });
    addEventListener("pointercancel", end, { once: true });
  };
  useEffect(() => {
    const entries = data?.rootEntries;
    if (entries) setTree((old) => ({ ...old, "": entries }));
  }, [data?.rootEntries]);
  const run = async (
    id: string,
    value: Record<string, unknown>,
    options: { quiet?: boolean } = {},
  ) => {
    const revision = bindingRevision.current;
    const readRequest = id === "read" ? ++readSequence.current : 0;
    const savingFile =
      id === "save"
        ? tabs.current.current.tabs.find((t) => t.file.path === value.path)
            ?.file
        : undefined;
    if (!activeBinding.current) return;
    if (
      id === "save" &&
      tabs.current.current.tabs.find((t) => t.file.path === value.path)
        ?.conflict
    )
      return false;
    if (id === "save") {
      const path = String(value.path);
      if (savingPaths.current.has(path)) return false;
      savingPaths.current.set(path, revision);
    }
    if (id === "read") {
      const existing = tabs.current.current.tabs.find(
        (t) => t.file.path === value.path,
      );
      if (existing) {
        tabs.update((s) => ({ ...s, selected: existing.file.path }));
        return true;
      }
    }
    if (id !== "read") {
      ++operations.current;
      setBusy(true);
    }
    try {
      let operation =
        id === "read"
          ? pendingReads.current.get(String(value.path))
          : undefined;
      if (!operation) {
        operation = api.command.execute<{ result?: Result }>(
          `yomni.file-manager.${id}`,
          value,
        );
        if (id === "read") {
          const request = operation;
          pendingReads.current.set(String(value.path), request);
          void request
            .finally(() => {
              if (pendingReads.current.get(String(value.path)) === request)
                pendingReads.current.delete(String(value.path));
            })
            .catch(() => {});
        }
      }
      const next = await operation;
      if (!activeBinding.current || revision !== bindingRevision.current)
        return;
      const result = next.result;
      if (id === "save" && (result?.type !== "changed" || !result.version))
        throw new Error("Save acknowledgement missing");
      if (!result) return false;
      if (result.type === "git-status") setGitEntries(result.entries);
      if (result.type === "listing") {
        setTree((old) => ({ ...old, [result.path]: result.entries }));
        if (!result.path && rootError) setRecoveredRoot(data);
      }
      if (result.type === "search") setSearchResult(result);
      if (result.type === "file") {
        if (readRequest !== readSequence.current) return false;
        tabs.update((s) => openTab(s, result, multiple));
      }
      if (result.type === "changed") {
        setTree((old) => ({ ...old, [result.parent]: result.entries }));
        if (
          result.version &&
          id === "save" &&
          tabs.current.current.tabs.find((t) => t.file.path === value.path)
            ?.file === savingFile
        ) {
          tabs.update((s) =>
            savedTab(
              s,
              String(value.path),
              result.version!,
              String(value.content),
            ),
          );
        } else if (result.removed) {
          tabs.update((s) => moveTabs(s, result.removed!, result.path));
        }
      }
      if (id === "save" && !options.quiet)
        void api.toast
          .show({ text: zh ? "已保存" : "Saved", level: "success" })
          .catch(() => {});
      return true;
    } catch (e) {
      if (activeBinding.current && revision === bindingRevision.current) {
        if (id === "save") {
          console.error("File save failed", e);
          if (savingFile && isSaveConflict(e)) {
            try {
              const response = await api.command.execute<{ result?: Result }>(
                "yomni.file-manager.read",
                { path: value.path },
              );
              const disk = response.result;
              if (
                activeBinding.current &&
                revision === bindingRevision.current &&
                disk?.type === "file"
              )
                tabs.update((state) =>
                  updateTab(state, String(value.path), (tab) =>
                    tab.file === savingFile
                      ? applyDiskSnapshot(tab, disk)
                      : tab,
                  ),
                );
            } catch (readError) {
              console.error("Conflict snapshot unavailable", readError);
            }
          }
          if (!activeBinding.current || revision !== bindingRevision.current)
            return false;
          void api.toast
            .show({ text: saveErrorText(e, snapshot.locale), level: "error" })
            .catch(() => {});
        } else reportError(e, id);
      }
      return false;
    } finally {
      if (
        id === "save" &&
        savingPaths.current.get(String(value.path)) === revision
      )
        savingPaths.current.delete(String(value.path));
      if (id !== "read" && revision === bindingRevision.current) {
        --operations.current;
        setBusy(operations.current > 0);
      }
    }
  };
  useAutosave({
    active,
    state: tabs.state,
    current: tabs.current,
    isBusy: () => operations.current > 0,
    save: (tab) =>
      run(
        "save",
        {
          path: tab.file.path,
          content: tab.content,
          version: tab.file.version,
        },
        { quiet: true },
      ),
  });
  const openAction = async (action: OpenAction, opener?: string) => {
    const source = tabs.current.current.tabs.find(
      (tab) => tab.file.path === tabs.current.current.selected,
    );
    if (!source || !activeBinding.current || operations.current > 0) return;
    const revision = bindingRevision.current;
    try {
      if (action === "default" || action === "application") {
        if (source.conflict) {
          void api.toast
            .show({
              text: zh ? "请先处理文件冲突" : "Resolve the file conflict first",
              level: "error",
            })
            .catch(() => {});
          return;
        }
        if (
          source.content !== source.saved &&
          !(await run(
            "save",
            {
              path: source.file.path,
              content: source.content,
              version: source.file.version,
            },
            { quiet: true },
          ))
        )
          return;
      }
      if (!activeBinding.current || revision !== bindingRevision.current)
        return;
      if (action === "save-as") {
        ++operations.current;
        setBusy(true);
        try {
          const response = await api.command.execute<{
            saveAs?: {
              saved: boolean;
              sourceReplaced?: boolean;
              version?: string;
              size?: number;
            };
          }>("yomni.file-manager.save-as", {
            path: source.file.path,
            version: source.file.version,
            ...(!source.file.readOnly &&
            !source.file.external &&
            !source.restore
              ? { content: source.content }
              : {}),
          });
          if (
            !activeBinding.current ||
            revision !== bindingRevision.current ||
            !response.saveAs?.saved
          )
            return;
          const result = response.saveAs;
          if (result.sourceReplaced && result.version) {
            tabs.update((state) => {
              const current = state.tabs.find(
                (tab) => tab.file.path === source.file.path,
              );
              if (current?.file !== source.file) return state;
              return source.file.readOnly || source.file.external
                ? updateTab(state, source.file.path, (tab) => ({
                    ...tab,
                    file: {
                      ...tab.file,
                      version: result.version!,
                      size: result.size ?? tab.file.size,
                    },
                  }))
                : savedTab(
                    state,
                    source.file.path,
                    result.version!,
                    source.content,
                  );
            });
          }
          void api.toast
            .show({ text: zh ? "已另存" : "Saved copy", level: "success" })
            .catch(() => {});
        } finally {
          if (revision === bindingRevision.current) {
            --operations.current;
            setBusy(operations.current > 0);
          }
        }
      } else {
        await api.command.execute(
          action === "terminal"
            ? "yomni.file-manager.context-action"
            : "yomni.file-manager.open",
          action === "terminal"
            ? { path: source.file.path, action: "terminal" }
            : {
                path: source.file.path,
                opener:
                  action === "default"
                    ? "default"
                    : action === "folder"
                      ? "folder"
                      : opener,
              },
        );
      }
    } catch (error) {
      if (!activeBinding.current || revision !== bindingRevision.current)
        return;
      console.error("File open action failed", error);
      void api.toast
        .show({
          text:
            action === "save-as" && isSaveConflict(error)
              ? saveErrorText(error, snapshot.locale)
              : fileActionErrorText(error, snapshot.locale),
          level: "error",
        })
        .catch(() => {});
    }
  };
  const resolvingConflict = useRef(false);
  const resolveFileConflict = async (path: string, action: ConflictAction) => {
    if (
      !activeBinding.current ||
      resolvingConflict.current ||
      operations.current > 0
    )
      return;
    const before = tabs.current.current.tabs.find(
      (tab) => tab.file.path === path,
    );
    if (!before?.conflict || before.file.readOnly || before.file.external)
      return;
    const revision = bindingRevision.current;
    resolvingConflict.current = true;
    ++operations.current;
    setBusy(true);
    try {
      const response = await api.command.execute<{ result?: Result }>(
        "yomni.file-manager.read",
        { path },
      );
      if (!activeBinding.current || revision !== bindingRevision.current)
        return;
      const disk = response.result;
      if (disk?.type !== "file")
        throw new Error("Conflict snapshot unavailable");
      const current = tabs.current.current.tabs.find(
        (tab) => tab.file.path === path,
      );
      if (
        !current ||
        current.file !== before.file ||
        current.conflict !== before.conflict ||
        current.content !== before.content
      )
        return;
      if (
        disk.version !== before.conflict.disk.version ||
        disk.content !== before.conflict.disk.content ||
        disk.readOnly ||
        disk.previewKind ||
        disk.textPage
      ) {
        tabs.update((state) =>
          updateTab(state, path, (tab) => applyDiskSnapshot(tab, disk)),
        );
        void api.toast
          .show({
            text: conflictText(snapshot.locale, "conflict.updated"),
            level: "info",
          })
          .catch(() => {});
        return;
      }
      const resolved = resolveConflict(before, action);
      tabs.update((state) => updateTab(state, path, () => resolved));
      if (action !== "edit" && resolved.content !== resolved.saved)
        await run("save", {
          path,
          content: resolved.content,
          version: resolved.file.version,
        });
    } catch (error) {
      if (!activeBinding.current || revision !== bindingRevision.current)
        return;
      console.error("Conflict resolution failed", error);
      void api.toast
        .show({
          text: conflictText(snapshot.locale, "conflict.failed"),
          level: "error",
        })
        .catch(() => {});
    } finally {
      resolvingConflict.current = false;
      if (revision === bindingRevision.current) {
        --operations.current;
        setBusy(operations.current > 0);
      }
    }
  };
  const guarded = async (action: () => unknown | Promise<unknown>) => {
    const revision = bindingRevision.current;
    try {
      if (tabs.current.current.tabs.some(isDirty)) {
        const confirmed = await api.dialog.confirm({
          title: zh ? "放弃修改" : "Discard changes",
          content: zh
            ? "有文件尚未保存，确定放弃修改吗？"
            : "There are unsaved files. Discard changes?",
          confirmText: zh ? "放弃修改" : "Discard changes",
          tone: "danger",
        });
        if (!confirmed) return;
      }
      if (activeBinding.current && revision === bindingRevision.current)
        await action();
    } catch (error) {
      if (activeBinding.current && revision === bindingRevision.current)
        reportError(error);
    }
  };
  const previousResource = useRef<{
    path: string;
    navigationId: string | undefined;
  }>(undefined);
  const revealResource = useEffectEvent(() => {
    const resource = data?.resourceFile;
    if (!resource) return;
    const location = data.resourceLocation;
    const previous = previousResource.current;
    const restoring = !previous && restored.state.tabs.length > 0;
    const navigating =
      previous?.path !== resource.path ||
      previous.navigationId !== location?.navigationId;
    previousResource.current = {
      path: resource.path,
      navigationId: location?.navigationId,
    };
    if (restoring && !location?.line && !location?.navigationId) return;
    const request = ++readSequence.current;
    const reveal = () => {
      if (request !== readSequence.current) return;
      if (navigating) setCompactTreeOpen(false);
      tabs.update((state) =>
        openFileLocation(state, resource, multiple, isMarkdown(resource.path), location),
      );
    };
    if (!multiple && tabs.current.current.selected !== resource.path) {
      void guarded(reveal);
    } else {
      reveal();
    }
  });
  useEffect(() => {
    revealResource();
  }, [
    data?.resourceFile?.path,
    data?.resourceFile?.version,
    data?.resourceLocation?.navigationId,
  ]);
  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s")
        return;
      event.preventDefault();
      if (file && dirty && !busy && !file.readOnly && !file.external)
        void run("save", {
          path: file.path,
          content,
          version: file.version,
        });
    };
    addEventListener("keydown", save);
    return () => removeEventListener("keydown", save);
  }, [file, content, dirty, busy]);
  const openFile = async (entry: Entry) => {
    if (entry.path === tabs.current.current.selected) {
      if (compact) returnToEditor();
      return;
    }
    const select = async () => {
      if ((await run("read", { path: entry.path })) && compact) returnToEditor();
    };
    if (multiple) await select();
    else await guarded(select);
  };
  const confirmDiscard = async (items: FileTab[]) => {
    const revision = bindingRevision.current;
    try {
      return (
        !items.some(isDirty) ||
        (await api.dialog.confirm({
          title: zh ? "放弃修改" : "Discard changes",
          content: zh
            ? "有文件尚未保存，确定放弃修改吗？"
            : "There are unsaved files. Discard changes?",
          confirmText: zh ? "放弃" : "Discard",
          tone: "danger",
        }))
      );
    } catch (error) {
      if (activeBinding.current && revision === bindingRevision.current)
        reportError(error);
      return false;
    }
  };
  const closeFiles = async (paths: string[]) => {
    const revision = bindingRevision.current;
    const current = tabs.current.current;
    const items = current.tabs.filter((tab) => paths.includes(tab.file.path));
    if (!items.length || !(await confirmDiscard(items))) return;
    if (
      !activeBinding.current ||
      revision !== bindingRevision.current ||
      current !== tabs.current.current
    )
      return;
    ++readSequence.current;
    tabs.update((s) =>
      items.reduce((next, tab) => closeTab(next, tab.file.path), s),
    );
  };
  const closeFile = (path: string) => closeFiles([path]);
  const tabAction = (
    path: string,
    action: "close" | "others" | "right" | "all",
  ) => {
    const items = tabs.current.current.tabs;
    const index = items.findIndex((tab) => tab.file.path === path);
    if (index < 0) return;
    const selected =
      action === "all"
        ? items
        : action === "right"
          ? items.slice(index + 1)
          : action === "others"
            ? items.filter((tab) => tab.file.path !== path)
            : [items[index]!];
    void closeFiles(selected.map((tab) => tab.file.path));
  };
  const toggleMultiple = async (enabled: boolean) => {
    const revision = bindingRevision.current;
    const current = tabs.current.current;
    if (
      !enabled &&
      !(await confirmDiscard(
        current.tabs.filter((t) => t.file.path !== current.selected),
      ))
    )
      return;
    if (
      !activeBinding.current ||
      revision !== bindingRevision.current ||
      current !== tabs.current.current
    )
      return;
    ++readSequence.current;
    if (!enabled)
      tabs.update((s) => ({
        ...s,
        tabs: s.tabs.filter((t) => t.file.path === s.selected),
      }));
    setMultiple(enabled);
    try {
      localStorage.setItem("yomni.file-manager.multiple-tabs", String(enabled));
    } catch {
      /* optional preference */
    }
  };
  const create = async (base: string, kind: "file" | "directory") => {
    const revision = bindingRevision.current;
    try {
      const value = (
        await api.dialog.prompt({
          title:
            kind === "directory"
              ? zh
                ? "新建文件夹"
                : "New folder"
              : zh
                ? "新建文件"
                : "New file",
          label: zh ? "名称" : "Name",
        })
      )?.trim();
      if (
        !value ||
        !activeBinding.current ||
        revision !== bindingRevision.current
      )
        return;
      await run("create", { path: base ? `${base}/${value}` : value, kind });
    } catch (error) {
      if (activeBinding.current && revision === bindingRevision.current)
        reportError(error);
    }
  };
  const renameEntry = (entry: Entry) => {
    void guarded(async () => {
      const revision = bindingRevision.current;
      const value = (
        await api.dialog.prompt({
          title: zh ? "重命名" : "Rename",
          label: zh ? "名称" : "Name",
          initialValue: entry.name,
        })
      )?.trim();
      if (
        !value ||
        !activeBinding.current ||
        revision !== bindingRevision.current
      )
        return;
      await run("rename", {
        path: entry.path,
        target: `${parentOf(entry.path)}${parentOf(entry.path) ? "/" : ""}${value}`,
      });
    });
  };
  const deleteEntry = (entry: Entry) => {
    void guarded(async () => {
      const revision = bindingRevision.current;
      const confirmed = await api.dialog.confirm({
        title: zh ? "确认删除" : "Confirm deletion",
        content: zh
          ? `确定删除“${entry.name}”吗？此操作无法撤销。`
          : `Delete “${entry.name}”? This cannot be undone.`,
        confirmText: zh ? "删除" : "Delete",
        tone: "danger",
      });
      if (
        confirmed &&
        activeBinding.current &&
        revision === bindingRevision.current
      )
        await run("delete", { path: entry.path });
    });
  };
  const contextActions = useFileContextActions({
    api,
    entry: contextMenu?.entry,
    active: active && !!contextMenu,
    zh,
    canOpen: data?.canOpenExternally !== false,
    paste: (path, target, move) =>
      run("context-action", { path, action: "paste", target, move }),
    binding: bindingRevision.current,
    search: (path) => {
      setSearchScope(path);
      setSearchResult(undefined);
      findFile();
    },
    refresh: () => {
      for (const path of Object.keys(tree)) void run("list", { path });
    },
    error: (error) => reportError(error),
  });
  const showMenu = (event: React.MouseEvent, entry?: Entry) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      entry,
      x: event.clientX,
      y: event.clientY,
      anchor:
        event.type === "contextmenu"
          ? undefined
          : (event.currentTarget as HTMLElement),
    });
  };
  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(undefined);
    };
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [contextMenu]);
  // Only expose entries reachable from the latest directory listings. Old renamed
  // or removed subtrees must not reappear just because their cache still exists.
  const treeEntries = useMemo(() => {
    const entries: Entry[] = [];
    const append = (path: string) => {
      for (const entry of tree[path] ?? []) {
        entries.push(entry);
        if (entry.kind === "directory") append(entry.path);
      }
    };
    append("");
    return entries;
  }, [tree]);
  const title =
    file?.path.split("/").at(-1) || (zh ? "选择一个文件" : "Select a file");
  const tabCount = tabs.state.tabs.length;
  // A resource-backed host tab already names the single file and can close it.
  const usesHostTitle =
    !!api.workspace &&
    !!file &&
    tabCount === 1 &&
    file.path === data?.resourceFile?.path;
  const showFileTabs = !usesHostTitle && multiple && tabCount > 0;
  const showBreadcrumbs = !usesHostTitle && !multiple;
  const compactFileActions = compact && !!file;
  const viewItems: MenuItem[] = [
    {
      label: zh ? "多标签页" : "Multiple tabs",
      icon: TabsIcon,
      checked: multiple,
      onSelect: () => void toggleMultiple(!multiple),
    },
    {
      label: zh ? "合并单子目录" : "Flatten empty directories",
      icon: TreeStructureIcon,
      checked: flatten,
      onSelect: () => setFlatten(!flatten),
    },
    {
      label: zh ? "显示 Git 状态" : "Show Git status",
      icon: GitBranchIcon,
      checked: showGit,
      onSelect: () => {
        setShowGit(!showGit);
        if (!showGit) void run("git-status", {});
      },
    },
    ...(usesHostTitle && file
      ? [
          {
            label: zh ? "关闭文件" : "Close file",
            icon: X,
            separatorBefore: true,
            onSelect: () => void closeFile(file.path),
          },
        ]
      : []),
  ];
  const canTogglePreview =
    !!file && !file.readOnly && !selectedTab?.conflict && isMarkdown(file.path);
  const previewLabel = preview
    ? zh
      ? "查看源代码"
      : "View source"
    : zh
      ? "预览文件"
      : "Preview file";
  const openControl = file && (
    <FileOpenControl
      key={file.path}
      api={api}
      file={file}
      active={active}
      busy={busy}
      zh={zh}
      canOpen={data?.canOpenExternally !== false}
      application={defaultApp}
      openers={data?.openers ?? []}
      onAction={openAction}
      overflowItems={
        compactFileActions
          ? [
              ...(canTogglePreview
                ? [
                    {
                      label: previewLabel,
                      icon: Code2,
                      onSelect: () => setPreview(!preview),
                    },
                  ]
                : []),
              ...viewItems,
            ]
          : undefined
      }
    />
  );
  const tabLabels = useMemo(
    () => filePathLabels(tabs.state.tabs.map((tab) => tab.file.path)),
    [tabs.state.tabs],
  );
  const tabStrip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = tabStrip.current;
    if (!active || !strip) return;
    const revealSelected = () => {
      const selected = strip.querySelector(".file-tab.selected");
      if (!selected || !strip.clientWidth) return;
      const viewport = strip.getBoundingClientRect();
      const bounds = selected.getBoundingClientRect();
      if (bounds.left < viewport.left) {
        strip.scrollLeft -= viewport.left - bounds.left;
      } else if (bounds.right > viewport.right) {
        strip.scrollLeft += bounds.right - viewport.right;
      }
    };
    revealSelected();
    const observer = new ResizeObserver(revealSelected);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [active, showFileTabs, file?.path]);
  if (workspaceRequired) {
    return (
      <main className="shell" data-theme={snapshot.theme?.mode ?? "light"}>
        <p className="tree-empty" role="status">
          {zh
            ? "在会话中选择项目后即可浏览文件。"
            : "Select a project in the conversation to browse its files."}
        </p>
      </main>
    );
  }
  return (
    <main
      ref={shellRef}
      data-theme={snapshot.theme?.mode ?? "light"}
      style={
        {
          colorScheme: snapshot.theme?.mode ?? "light",
          "--file-tree-min-width": `${MIN_TREE_WIDTH}px`,
          "--file-editor-min-width": `${MIN_EDITOR_WIDTH}px`,
          "--file-tree-resizer-width": `${TREE_RESIZER_WIDTH}px`,
        } as React.CSSProperties
      }
      className={`shell${compact ? " compact" : ""}${!showTree ? " collapsed" : ""}${compact && showTree ? " tree-only" : ""}${!compact && treeDrag?.active ? ` dragging-tree dock-${treeDrag.target}` : ""}${!compact && treeSettling ? " tree-settling" : ""}`}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          compact &&
          showTree &&
          file &&
          !contextMenu &&
          !tabMenu
        ) {
          event.stopPropagation();
          returnToEditor();
        }
      }}
    >
      <nav className="file-toolbar">
        {usesHostTitle && file && (
          <div className="file-single-title">
            <FileTypeIcon path={file.path} />
            <Tooltip content={file.path}>
              <span>{title}</span>
            </Tooltip>
            {selectedTab && isDirty(selectedTab) && (
              <span aria-label={zh ? "未保存" : "Modified"}>•</span>
            )}
            <CapsuleButton
              title={`${zh ? "关闭" : "Close"} ${file.path}`}
              onClick={() => void closeFile(file.path)}
            >
              <X />
            </CapsuleButton>
          </div>
        )}
        <div
          className="file-navigation"
          hidden={!showFileTabs && !showBreadcrumbs}
        >
          {showFileTabs && (
            <div
              ref={tabStrip}
              className="file-tabs"
              role="tablist"
              aria-label={zh ? "打开的文件" : "Open files"}
            >
              {tabs.state.tabs.map((tab) => {
                const path = tab.file.path;
                const label = tabLabels.get(path);
                return (
                  <div
                    className={`file-tab${path === file?.path ? " selected" : ""}`}
                    key={path}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setTabMenu({
                        path,
                        x: event.clientX,
                        y: event.clientY,
                      });
                    }}
                  >
                    <Tooltip content={path}>
                      <button
                        role="tab"
                        aria-selected={path === file?.path}
                        onClick={() => {
                          ++readSequence.current;
                          setCompactTreeOpen(false);
                          tabs.update((s) => ({ ...s, selected: path }));
                        }}
                      >
                        <FileTypeIcon path={path} />
                        <span>{label?.name}</span>
                        {label?.directory && (
                          <span className="file-tab-directory">
                            {label.directory}
                          </span>
                        )}
                        {isDirty(tab) && (
                          <span aria-label={zh ? "未保存" : "Modified"}>
                            •
                          </span>
                        )}
                      </button>
                    </Tooltip>
                    <CapsuleButton
                      className="tab-close"
                      title={`${zh ? "关闭" : "Close"} ${path}`}
                      onClick={() => void closeFile(path)}
                    >
                      <X />
                    </CapsuleButton>
                  </div>
                );
              })}
            </div>
          )}
          {showBreadcrumbs && (
            <FileBreadcrumbs
              api={api}
              active={active}
              rootName={data?.rootName ?? title}
              theme={snapshot.theme?.mode}
              path={file?.path}
              external={file?.external}
              zh={zh}
              onSelect={openFile}
            />
          )}
        </div>
        <div className="file-actions">
          <CapsuleGroup className="file-action-capsule">
            {!file?.external && (
              <Tooltip content={zh ? "查找文件" : "Find file"}>
                <CapsuleButton
                  aria-label={zh ? "查找文件" : "Find file"}
                  onClick={findFile}
                >
                  <Search />
                </CapsuleButton>
              </Tooltip>
            )}
            {!file?.external && (!compact || file) && (
              <Tooltip content={zh ? "切换目录树" : "Toggle tree"}>
                <CapsuleButton
                  ref={treeToggle}
                  aria-label={zh ? "切换目录树" : "Toggle tree"}
                  aria-controls={treeId}
                  aria-pressed={showTree}
                  onClick={() => {
                    if (compact) setCompactTreeOpen(!showTree);
                    else setCollapsed(showTree);
                  }}
                >
                  {!showTree ? (
                    treeSide === "left" ? (
                      <PanelLeftOpen />
                    ) : (
                      <PanelRightOpen />
                    )
                  ) : treeSide === "left" ? (
                    <PanelLeftClose />
                  ) : (
                    <PanelRightClose />
                  )}
                </CapsuleButton>
              </Tooltip>
            )}
            {compactFileActions ? (
              openControl
            ) : (
              <Menu
                label={zh ? "显示选项" : "View options"}
                triggerContent={<More />}
                popupAlign="end"
                size="compact"
                items={viewItems}
              />
            )}
          </CapsuleGroup>
          {!compactFileActions && canTogglePreview && (
            <Tooltip content={previewLabel}>
              <button
                className="file-preview-toggle"
                aria-label={previewLabel}
                onClick={() => setPreview(!preview)}
              >
                <Code2 />
                <span>
                  {preview
                    ? previewLabel
                    : zh
                      ? "预览"
                      : "Preview"}
                </span>
              </button>
            </Tooltip>
          )}

          {!compactFileActions && openControl}
        </div>
      </nav>
      <div className="file-workbench">
        <aside
          id={treeId}
          className="tree-panel"
          style={
            {
              "--file-tree-width": `${treeWidth}px`,
              order: treeSide === "left" ? 0 : 2,
              "--tree-drag-x": treeDrag?.active
                ? `${treeDrag.x - treeDrag.startX}px`
                : "0px",
              "--tree-dock-shift": treeDrag?.active
                ? `${
                    treeDrag.target === treeSide
                      ? 0
                      : treeSide === "left"
                        ? treeDrag.dockSpan
                        : -treeDrag.dockSpan
                  }px`
                : "0px",
            } as React.CSSProperties
          }
        >
          <form
            className="search-box tree-titlebar"
            onPointerDown={beginTreeDrag}
            onSubmit={(event) => {
              event.preventDefault();
              if (query.trim())
                void run("search", { query: query.trim(), path: searchScope });
            }}
          >
            <Search />
            <input
              ref={searchInput}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (!event.target.value) setSearchResult(undefined);
              }}
              placeholder={
                searchScope
                  ? zh
                    ? `在 ${searchScope} 中按文件名搜索`
                    : `Search file names in ${searchScope}`
                  : zh
                    ? "按文件名搜索"
                    : "Search file names"
              }
              maxLength={200}
            />
            {query && (
              <Tooltip content={zh ? "清除" : "Clear"}>
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setSearchScope("");
                    setSearchResult(undefined);
                  }}
                >
                  <X />
                </button>
              </Tooltip>
            )}
          </form>
          <div className="tree" onContextMenu={(event) => showMenu(event)}>
            {rootError && (
              <div className="tree-error" role="alert">
                <p>
                  {fileActionErrorText(
                    rootError,
                    snapshot.locale,
                    "directory",
                  )}
                </p>
                <button
                  disabled={busy}
                  onClick={() => void run("list", { path: "" })}
                >
                  {zh ? "重试" : "Retry"}
                </button>
              </div>
            )}
            {searchResult ? (
              <div className="search-results">
                <small>
                  {searchResult.entries.length} {zh ? "个结果" : "results"}
                  {searchResult.truncated
                    ? zh
                      ? "（已截断）"
                      : " (limited)"
                    : ""}
                </small>
                {searchResult.entries.map((entry) => (
                  <button
                    key={entry.path}
                    style={
                      contextActions.cutPath &&
                      (entry.path === contextActions.cutPath ||
                        entry.path.startsWith(contextActions.cutPath + "/"))
                        ? { opacity: 0.45 }
                        : undefined
                    }
                    onClick={() => openFile(entry)}
                  >
                    <TypeIcon entry={entry} />
                    <span>
                      <strong>{entry.name}</strong>
                      <small>{parentOf(entry.path) || "/"}</small>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <FileTreeView
                entries={treeEntries}
                flattenEmptyDirectories={flatten}
                gitStatus={showGit ? gitEntries : undefined}
                canMutate={
                  !busy &&
                  !dirty &&
                  !file?.external &&
                  data?.allowPluginMenu !== false
                }
                onMove={async (moves) => {
                  const revision = bindingRevision.current;
                  if (dirty || busy || !activeBinding.current) return;
                  try {
                    for (const move of moves) {
                      if (
                        !activeBinding.current ||
                        revision !== bindingRevision.current
                      )
                        break;
                      if (
                        !(await run("rename", {
                          path: move.from,
                          target: move.to,
                        }))
                      )
                        throw new Error(zh ? "移动未完成" : "Move failed");
                    }
                  } finally {
                    if (
                      activeBinding.current &&
                      revision === bindingRevision.current
                    ) {
                      for (const path of new Set([
                        "",
                        ...moves.flatMap((move) => [
                          parentOf(move.from),
                          parentOf(move.to),
                        ]),
                      ]))
                        await run("list", { path });
                      if (showGit) await run("git-status", {});
                    }
                  }
                }}
                onError={(error) => reportError(error)}
                selected={file?.path}
                cutPaths={
                  contextActions.cutPath ? [contextActions.cutPath] : []
                }
                theme={snapshot.theme?.mode}
                label={zh ? "文件" : "Files"}
                onOpen={async (path) => {
                  const entry = treeEntries.find((item) => item.path === path);
                  if (entry) await openFile(entry);
                }}
                onExpand={(path) => {
                  if (!tree[path]) void run("list", { path });
                }}
                onContextMenu={(item, anchor) => {
                  const entry = treeEntries.find(
                    (entry) => entry.path === item.path,
                  );
                  if (!entry) return;
                  if (anchor instanceof HTMLElement) {
                    const bounds = anchor.getBoundingClientRect();
                    setContextMenu({
                      entry,
                      anchor,
                      x: bounds.left,
                      y: bounds.bottom,
                    });
                  } else setContextMenu({ entry, ...anchor });
                }}
              />
            )}
          </div>
        </aside>
        <div
          className="tree-resize"
          style={{ order: 1 }}
          role="separator"
          aria-orientation="vertical"
          aria-label={zh ? "调整文件区宽度" : "Resize file area"}
          onPointerDown={(event) => {
            if (event.button !== 0 || !shellRef.current) return;
            event.preventDefault();
            const handle = event.currentTarget;
            const pointerId = event.pointerId;
            handle.setPointerCapture(pointerId);
            handle.dataset.resizing = "true";
            const bounds = shellRef.current.getBoundingClientRect();
            const move = (next: PointerEvent) => {
              const raw =
                treeSide === "left"
                  ? next.clientX - bounds.left
                  : bounds.right - next.clientX;
              const max = Math.min(
                bounds.width * 0.62,
                bounds.width - MIN_EDITOR_WIDTH - TREE_RESIZER_WIDTH,
              );
              setTreeWidth(
                Math.round(Math.max(MIN_TREE_WIDTH, Math.min(max, raw))),
              );
            };
            const end = () => {
              delete handle.dataset.resizing;
              if (handle.hasPointerCapture(pointerId))
                handle.releasePointerCapture(pointerId);
              removeEventListener("pointermove", move);
              removeEventListener("pointerup", end);
              removeEventListener("pointercancel", end);
            };
            addEventListener("pointermove", move);
            addEventListener("pointerup", end, { once: true });
            addEventListener("pointercancel", end, { once: true });
          }}
        />
        <section
          className="workspace"
          style={{ order: treeSide === "left" ? 2 : 0 }}
        >
          {selectedTab?.externalChange && !selectedTab.conflict && (
            <p className="external-file-notice" role="status">
              {selectedTab.externalChange === "deleted"
                ? zh
                  ? "文件已被删除，内容已保留。"
                  : "File deleted. Its contents are preserved."
                : zh
                  ? "文件已被外部修改，未保存内容已保留；保存时仍会检查冲突。"
                  : "File changed on disk. Your edits are preserved; saving still checks for conflicts."}
            </p>
          )}
          <div className="content">
            {!file && (
              <div className="empty">
                <FileText />
                <h2>{zh ? "选择文件" : "Choose a file"}</h2>
              </div>
            )}
            {selectedTab?.restore && (
              <p role="status">{zh ? "正在恢复文件…" : "Restoring file…"}</p>
            )}
            {tabs.state.tabs
              .filter((tab) => !tab.restore)
              .map((tab) => (
                <FilePane
                  officeApi={api}
                  readers={readers}
                  officeBasePath={data?.menuBasePath}
                  key={tab.file.path}
                  tab={tab}
                  visible={tab.file.path === file?.path}
                  dark={snapshot?.theme?.mode === "dark"}
                  update={tabs.update}
                  locale={snapshot.locale}
                  busy={busy}
                  onResolveConflict={resolveFileConflict}
                  onError={reportError}
                  copyText={
                    active && typeof api.copyText === "function"
                      ? copyText
                      : undefined
                  }
                  onQuoteSelection={
                    active && api.services && data?.allowPluginMenu !== false
                      ? quoteSelection
                      : undefined
                  }
                  onOpenLink={openLinkedFile}
                  loadPage={async (path, request) => {
                    const data = await api.command.execute<{
                      result: { type: "file" } & FileData;
                    }>("yomni.file-manager.read", { path, ...request });
                    return data.result;
                  }}
                />
              ))}
          </div>
        </section>
      </div>
      {tabMenu && (
        <TabActionsMenu
          anchor={tabMenu}
          locale={snapshot.locale}
          onClose={() => setTabMenu(undefined)}
          onSelect={(action) => tabAction(tabMenu.path, action)}
        />
      )}
      {contextMenu && (
        <FileActionsMenu
          extensions={fileSlot.contributions.map((item) => ({
            id: item.id,
            title: String(item.content.title),
            owner: item.owner,
            execute: async () => {
              try {
                const input = resolveMenuInput(
                  item.content.input as Record<string, unknown>,
                  fileSlot.context,
                );
                await fileSlot.invoke(item, {
                  command: String(item.content.command),
                  input,
                });
                setContextMenu(undefined);
                await run("list", { path: "" });
              } catch (error) {
                reportError(error);
              }
            },
          }))}
          anchor={contextMenu.anchor ?? { x: contextMenu.x, y: contextMenu.y }}
          zh={zh}
          hasEntry={!!contextMenu.entry}
          actions={contextActions.items}
          trailingActions={[contextActions.addToChat]}
          onClose={() => setContextMenu(undefined)}
          onCreate={(kind) =>
            create(
              contextMenu.entry?.kind === "directory"
                ? contextMenu.entry.path
                : parentOf(contextMenu.entry?.path || ""),
              kind,
            )
          }
          onRename={() => {
            if (contextMenu.entry) renameEntry(contextMenu.entry);
          }}
          onDelete={() => {
            if (contextMenu.entry) deleteEntry(contextMenu.entry);
          }}
        />
      )}
    </main>
  );
}
