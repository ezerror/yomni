import editorCss from "@blocknote/mantine/style.css?inline";
import workbenchCss from "./style.css?inline";
import React, { useEffect, useRef, useState, type DragEvent } from "react";
import {
  Button,
  Input,
  Menu,
  Tooltip,
  UiProvider,
  Tabs,
  TabsList,
  TabsTrigger,
  LibraryFileBrowser,
  LibraryTree,
  Dialog,
  IndexingStatusBadge,
  type LibraryTreeNode,
  type LibraryFileItem,
  type LibraryFileView,
  type MenuItem,
} from "@yomni/ui";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  FolderPlus,
  Ellipsis as MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings2,
  Trash2,
  Upload,
  X,
} from "@yomni/ui/icons";
import { KnowledgeMarkdown } from "./editor/markdown-preview.tsx";
import { BLOCK_FORMAT_VERSION } from "../src/blocks.ts";
import { descendants, folderPath } from "../src/tree.ts";
import type { LibraryArea } from "../src/libraries.ts";
import type { DocumentSummary } from "../src/view.ts";
import { PdfPreview } from "./pdf-preview.tsx";
import { useKnowledge } from "./use-knowledge.ts";
import { RetrievalSettings } from "./retrieval-settings.tsx";
import { FileDialog, type FileOperation } from "./file-dialog.tsx";
import type { PluginHostWorkbenchProps } from "@yomni/contracts";
import { KnowledgeIndexSummary } from "./index-status.tsx";
import { droppedFiles } from "./dropped-files.ts";

type EditorModule = typeof import("./editor/block-editor.tsx");

const dragType = "application/x-yomni-knowledge";
type DragItem = {
  kind: "folder" | "document";
  id: string;
  libraryId: string;
  version?: number | undefined;
  items?: DragItem[];
};
const sizeLabel = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 * 1024
      ? (bytes / 1024).toFixed(1) + " KB"
      : (bytes / 1024 / 1024).toFixed(1) + " MB";

export function App({
  api,
  snapshot,
  overlayRoot,
}: PluginHostWorkbenchProps) {
  const c = useKnowledge(api, snapshot),
    data = c.data;
  const t = c.t;
  const [mode, setMode] = useState<"browse" | "search" | EditorModule>("browse");
  const [operation, setOperation] = useState<FileOperation>();
  const [settings, setSettings] = useState(false),
    [previewOpen, setPreviewOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => innerWidth >= 700);
  const [fileView, setFileView] = useState<LibraryFileView>(() => {
    try {
      return localStorage.getItem("yomni.knowledge.file-view") === "grid"
        ? "grid"
        : "list";
    } catch {
      return "list";
    }
  });
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [sortBy, setSortBy] = useState<"name" | "updated" | "size">("updated"),
    [descending, setDescending] = useState(true);
  const [dragOver, setDragOver] = useState(false),
    [treeQuery, setTreeQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const shortcutModifier = /Mac|iPhone|iPad/.test(navigator.platform)
    ? "Cmd"
    : "Ctrl";
  useEffect(() => {
    let narrow: boolean | undefined;
    const resize = () => {
      const next = innerWidth < 700;
      if (next !== narrow) setSidebarOpen(!next);
      narrow = next;
    };
    resize();
    addEventListener("resize", resize);
    return () => removeEventListener("resize", resize);
  }, []);
  const library = data?.libraries.find((item) => item.id === data.libraryId);
  const path = folderPath(data?.folders ?? [], data?.folderId ?? "");
  const initialLocation = useRef(true);
  useEffect(() => {
    const first = initialLocation.current;
    initialLocation.current = false;
    if (first && !data?.libraryId && !path.length) return;
    setExpanded(
      (value) =>
        new Set([
          ...value,
          ...(data?.libraryId ? [data.libraryId] : []),
          ...path.map((item) => item.id),
        ]),
    );
    setPreviewOpen(false);
    setSelection(new Set());
  }, [data?.libraryId, data?.folderId]);
  const browsing = () => {
    setMode("browse");
    setPreviewOpen(false);
  };
  const perform = async (id: string, value?: string) => {
    if (
      await c.run(async () => {
        await c.act(id, value);
      }, t("Cannot open this folder. Refresh and try again."))
    )
      browsing();
  };
  const openFolder = (id: string) => perform("openFolder", id);
  const selectLibrary = (id: string) => perform("selectLibrary", id);
  // Resolve the editor alongside the requested document. Browsing a library
  // never needs to initialise the block schema, editor menus or extensions.
  const showEditor = async (opening: Promise<boolean>) => {
    const [opened, editor] = await Promise.all([
      opening,
      import("./editor/block-editor.tsx").catch(() => undefined),
    ]);
    if (!opened) return;
    if (!editor) {
      c.setNotice(t("Cannot open this document. Refresh the folder and try again."));
      return;
    }
    setMode(editor);
    setPreviewOpen(false);
  };
  const openDocument = (
    id: string,
    libraryId = data?.libraryId,
    blockId?: string,
  ) => showEditor(c.navigate(id, libraryId, blockId));
  const createDocument = (
    libraryId = data?.libraryId,
    parentId = data?.folderId ?? "",
  ) =>
    showEditor(
      c.run(async () => {
        if (libraryId !== data?.libraryId)
          await c.act("selectLibrary", libraryId);
        await c.act("openFolder", parentId);
        await c.act(
          "import",
          JSON.stringify({
            title: t("Untitled document") + ".md",
            content: "",
          }),
        );
      }, t("Cannot create a document. Reopen the folder and try again.")),
    );
  const makeLibrary = (area: LibraryArea = data?.area ?? "project") =>
    setOperation({ kind: "library", action: "create", area });
  const makeFolder = (
    libraryId = data?.libraryId,
    parentId = data?.folderId ?? "",
  ) => setOperation({ kind: "folder", action: "create", libraryId, parentId });
  const documentActions = (
    doc: DocumentSummary,
    shortcuts = false,
  ): MenuItem[] => [
    {
      label: t("Open"),
      icon: FileText,
      ...(shortcuts ? { shortcut: "Enter" } : {}),
      onSelect: () => void openDocument(doc.id),
    },
    ...(data?.vector.documents[doc.id]?.status === "failed"
      ? [
          {
            label: t("Retry indexing"),
            onSelect: () =>
              void c.run(async () => {
                await c.act("retryDocument", doc.id);
              }, t("Retry failed. Check the model connection and try again.")),
          },
        ]
      : []),
    ...(["rename", "move", "copy"] as const).map((action) => ({
      label: { rename: t("Rename"), move: t("Move to…"), copy: t("Copy to…") }[
        action
      ],
      ...(shortcuts && action === "rename" ? { shortcut: "F2" } : {}),
      onSelect: () =>
        setOperation({
          kind: "document",
          action,
          id: doc.id,
          name: doc.title,
          version: doc.version,
          libraryId: data?.libraryId,
        }),
    })),
    {
      label: t("Delete"),
      icon: Trash2,
      danger: true,
      ...(shortcuts ? { shortcut: "Delete" } : {}),
      separatorBefore: true,
      onSelect: () =>
        setOperation({
          kind: "document",
          action: "delete",
          id: doc.id,
          name: doc.title,
          version: doc.version,
          libraryId: data?.libraryId,
        }),
    },
  ];
  const folderActions = (
    id: string,
    libraryId = data?.libraryId,
    shortcuts = false,
  ): MenuItem[] => {
    const item = data?.libraries
      .find((item) => item.id === libraryId)
      ?.folders.find((folder) => folder.id === id);
    return [
      {
        label: t("New document"),
        icon: FilePlus2,
        onSelect: () => void createDocument(libraryId, id),
      },
      {
        label: t("New folder"),
        icon: FolderPlus,
        onSelect: () => makeFolder(libraryId, id),
      },
      ...(["rename", "move", "delete"] as const).map((action) => ({
        label: {
          rename: t("Rename"),
          move: t("Move to…"),
          delete: t("Delete"),
        }[action],
        ...(shortcuts && action !== "move"
          ? { shortcut: action === "rename" ? "F2" : "Delete" }
          : {}),
        ...(action === "delete" ? { danger: true, separatorBefore: true } : {}),
        onSelect: () =>
          setOperation({
            kind: "folder",
            action,
            id,
            libraryId,
            name: item?.name,
          }),
      })),
    ];
  };
  const libraryActions = (id: string): MenuItem[] => {
    const item = data?.libraries.find((item) => item.id === id);
    return [
      {
        label: t("New document"),
        icon: FilePlus2,
        onSelect: () => void createDocument(id, ""),
      },
      {
        label: t("New folder"),
        icon: FolderPlus,
        onSelect: () => makeFolder(id, ""),
      },
      {
        label: t("Rename"),
        onSelect: () =>
          setOperation({
            kind: "library",
            action: "rename",
            id,
            name: item?.name,
          }),
      },
      {
        label: t("Delete library"),
        danger: true,
        separatorBefore: true,
        onSelect: () =>
          setOperation({
            kind: "library",
            action: "delete",
            id,
            name: item?.name,
          }),
      },
    ];
  };
  const nodeLocations = new Map<
    string,
    { libraryId: string; folderId: string }
  >();
  const nodes: LibraryTreeNode[] = (data?.libraries ?? [])
    .filter((item) => item.area === data?.area)
    .map((item) => {
      nodeLocations.set(item.id, { libraryId: item.id, folderId: "" });
      const children = (parentId: string): LibraryTreeNode[] =>
        item.folders
          .filter((folder) => folder.parentId === parentId)
          .map((folder) => {
            nodeLocations.set(folder.id, {
              libraryId: item.id,
              folderId: folder.id,
            });
            return {
              id: folder.id,
              name: folder.name,
              kind: "folder",
              count: item.folderCounts[folder.id] ?? 0,
              draggable: true,
              children: children(folder.id),
            };
          });
      return {
        id: item.id,
        name: item.name,
        kind: "library",
        count: item.count,
        children: children(""),
      };
    });
  const filterTree = (nodes: readonly LibraryTreeNode[]): LibraryTreeNode[] =>
    nodes.flatMap((node) => {
      if (
        !treeQuery ||
        node.name.toLocaleLowerCase().includes(treeQuery.toLocaleLowerCase())
      )
        return [node];
      const children = filterTree(node.children ?? []);
      return children.length ? [{ ...node, children }] : [];
    });
  const startDrag = (item: DragItem, event: DragEvent) => {
    const items = selection.has(item.id)
      ? files
          .filter((file) => selection.has(file.id))
          .map((file) => ({
            kind: file.kind,
            id: file.id,
            libraryId: item.libraryId,
            version: data?.documents.find((doc) => doc.id === file.id)?.version,
          }))
      : [item];
    if (!selection.has(item.id)) setSelection(new Set([item.id]));
    event.dataTransfer.setData(dragType, JSON.stringify({ ...item, items }));
    event.dataTransfer.effectAllowed = "move";
  };
  const acceptDrop = (event: DragEvent) => {
    if (c.working || !data?.libraryId) return;
    if (
      Array.from(event.dataTransfer.types).some(
        (type) => type === "Files" || type === dragType,
      )
    ) {
      event.preventDefault();
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes("Files")
        ? "copy"
        : "move";
    }
  };
  const drop = async (
    event: DragEvent,
    libraryId = data?.libraryId,
    folderId = data?.folderId ?? "",
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    if (c.working || !libraryId) return;
    if (event.dataTransfer.types.includes("Files")) {
      try {
        const files = await droppedFiles(event.dataTransfer);
        if (await c.importFiles(files, libraryId, folderId)) browsing();
      } catch {
        c.setNotice(
          t("Cannot read the dropped folder. Use Upload folder to try again."),
        );
      }
      return;
    }
    const raw = event.dataTransfer.getData(dragType);
    if (!raw) return;
    let item: DragItem;
    try {
      item = JSON.parse(raw);
    } catch {
      return;
    }
    const items = item.items?.length ? item.items : [item];
    if (
      items.some(
        (entry) => entry.kind === "folder" && entry.libraryId !== libraryId,
      )
    ) {
      c.setNotice(
        t(
          "Folders can move within a library. Move or copy documents to organize across libraries.",
        ),
      );
      return;
    }
    const ok = await c.run(async () => {
      for (const item of items) {
        if (item.libraryId !== data?.libraryId)
          await c.act("selectLibrary", item.libraryId);
        await c.act(
          item.kind === "folder" ? "moveFolder" : "moveDocument",
          JSON.stringify({
            id: item.id,
            version: item.version,
            parentId: folderId,
            folderId,
            libraryId,
          }),
        );
        if (data?.libraryId && data.libraryId !== item.libraryId)
          await c.act("selectLibrary", data.libraryId);
      }
    }, t("Some items could not be moved. Check for duplicate names and retry the remaining items."));
    if (ok) {
      setSelection(new Set());
      browsing();
    }
  };
  const displayedFolders = (data?.folders ?? [])
    .filter((item) => item.parentId === data?.folderId)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, c.locale) *
        (sortBy === "name" && descending ? -1 : 1),
    );
  const displayedDocuments = (data?.documents ?? [])
    .filter((doc) => (doc.folderId ?? "") === (data?.folderId ?? ""))
    .sort(
      (a, b) =>
        (sortBy === "name"
          ? a.title.localeCompare(b.title, c.locale)
          : sortBy === "size"
            ? a.size - b.size
            : a.updatedAt.localeCompare(b.updatedAt)) * (descending ? -1 : 1),
    );
  const files: LibraryFileItem[] = [
    ...displayedFolders.map((folder) => ({
      id: folder.id,
      kind: "folder" as const,
      name: folder.name,
      count: library?.folderCounts[folder.id] ?? 0,
    })),
    ...displayedDocuments.map((doc) => ({
      id: doc.id,
      kind: "document" as const,
      name: doc.title,
      updated: new Date(doc.updatedAt).toLocaleDateString(c.locale),
      source: t(doc.source === "本地导入" ? "Uploaded" : "Document"),
      size: sizeLabel(doc.size),
      status: data?.vector.documents[doc.id] ? (
        <IndexingStatusBadge
          {...data.vector.documents[doc.id]!}
          error={
            data.vector.documents[doc.id]!.error
              ? t(data.vector.documents[doc.id]!.error!)
              : undefined
          }
        />
      ) : undefined,
    })),
  ];
  const selectedFiles = files.filter((file) => selection.has(file.id));
  const selectionOperation = (
    action: "move" | "copy" | "delete",
    targets = selectedFiles,
  ) =>
    setOperation({
      kind: "selection",
      action,
      libraryId: data?.libraryId,
      name: targets.map((file) => file.name).join("、"),
      items: targets.map((file) => ({
        id: file.id,
        kind: file.kind,
        version: data?.documents.find((doc) => doc.id === file.id)?.version,
      })),
    });
  const bulkActions = (targets: readonly LibraryFileItem[]): MenuItem[] => [
    {
      label: t("Move to…"),
      disabled: c.working,
      onSelect: () => selectionOperation("move", [...targets]),
    },
    ...(targets.every((file) => file.kind === "document")
      ? [
          {
            label: t("Copy to…"),
            disabled: c.working,
            onSelect: () => selectionOperation("copy", [...targets]),
          },
        ]
      : []),
    {
      label: t("Delete"),
      danger: true,
      shortcut: "Delete",
      separatorBefore: true,
      disabled: c.working,
      onSelect: () => selectionOperation("delete", [...targets]),
    },
  ];
  const uploadActions: MenuItem[] = [
    {
      label: t("Upload files"),
      icon: Upload,
      onSelect: () => input.current?.click(),
    },
    {
      label: t("Upload folder"),
      icon: FolderPlus,
      onSelect: () => folderInput.current?.click(),
    },
  ];
  const search = () => {
    if (!c.query.trim()) return;
    setMode("search");
    void c.run(async () => {
      await c.act("search", c.query);
    }, t("Search failed. Try again shortly."));
  };
  const editor =
    typeof mode === "object" &&
    data?.selected &&
    c.draft &&
    c.draft.id === data.selected.id
      ? mode
      : undefined;
  const colors = Object.fromEntries(
    Object.entries(c.snapshot?.theme?.colors ?? {}).map(([key, value]) => [
      "--yomni-" + key,
      value,
    ]),
  ) as React.CSSProperties;
  const theme = c.snapshot?.theme?.mode === "dark" ? "dark" : "light";
  if (!c.snapshot)
    return (
      <div role="status" className="knowledge-initial">
        {t("Loading knowledge…")}
      </div>
    );
  return (
    <UiProvider
      locale={c.locale}
      theme={theme}
      density="compact"
      style={{ ...colors, height: "100%", minHeight: 0 }}
      portalContainer={overlayRoot}
    >
      {editor && <style>{editorCss}</style>}
      <style>{workbenchCss}</style>
      <main
        className="knowledge-workbench"
        data-sidebar={sidebarOpen}
        aria-busy={c.working}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.repeat ||
            event.altKey ||
            event.shiftKey ||
            !(event.ctrlKey || event.metaKey) ||
            event.key.toLowerCase() !== "f" ||
            c.working ||
            operation ||
            settings ||
            c.preview ||
            (event.target as Element).closest("[role=dialog],[role=menu]")
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          searchInput.current?.focus();
          searchInput.current?.select();
        }}
      >
        {sidebarOpen && (
          <aside
            className="knowledge-navigation"
            aria-label={t("Knowledge navigation")}
          >
            <header className="knowledge-nav-header">
              <h1>{t("Knowledge")}</h1>
              <Tooltip content={t("New library")}>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t("New library")}
                  onClick={() => makeLibrary()}
                >
                  <Plus size={17} />
                </Button>
              </Tooltip>
              <Tooltip content={t("Collapse navigation")}>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t("Collapse navigation")}
                  onClick={() => setSidebarOpen(false)}
                >
                  <PanelLeft size={15} />
                </Button>
              </Tooltip>
            </header>
            <div className="knowledge-nav-search">
              <Input
                label={t("Filter folders")}
                disabled={c.working}
                hideLabel
                leftIcon={<Search size={15} />}
                value={treeQuery}
                onChange={setTreeQuery}
                placeholder={t("Find a library or folder")}
              />
              {treeQuery && (
                <Button
                  className="knowledge-search-submit"
                  variant="quiet"
                  size="icon"
                  aria-label={t("Clear folder filter")}
                  onClick={() => setTreeQuery("")}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
            <Tabs
              variant="segment"
              tone="neutral"
              value={data?.area ?? "project"}
              onValueChange={(value) => {
                setTreeQuery("");
                void perform("setArea", value);
              }}
            >
              <TabsList aria-label={t("Library scope")}>
                <TabsTrigger value="project" disabled={c.working}>
                  {t("Project")}
                </TabsTrigger>
                <TabsTrigger value="shared" disabled={c.working}>
                  {t("Shared")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="knowledge-tree-scroll">
              <LibraryTree
                disabled={c.working}
                nodes={filterTree(nodes)}
                selectedId={data?.folderId || data?.libraryId || ""}
                expanded={treeQuery ? new Set(nodeLocations.keys()) : expanded}
                onExpandedChange={(id, open) =>
                  setExpanded((value) => {
                    const next = new Set(value);
                    if (open) next.add(id);
                    else next.delete(id);
                    return next;
                  })
                }
                onOpen={(id) => {
                  const loc = nodeLocations.get(id);
                  if (loc) {
                    if (loc.libraryId === data?.libraryId)
                      void openFolder(loc.folderId);
                    else
                      void c
                        .run(async () => {
                          await c.act("selectLibrary", loc.libraryId);
                          if (loc.folderId)
                            await c.act("openFolder", loc.folderId);
                        }, t("Cannot open this folder. Refresh and try again."))
                        .then((ok) => {
                          if (ok) browsing();
                        });
                  }
                }}
                actions={(node) =>
                  node.kind === "library"
                    ? libraryActions(node.id)
                    : folderActions(
                        node.id,
                        nodeLocations.get(node.id)?.libraryId,
                      )
                }
                onDragStart={(id, event) => {
                  const loc = nodeLocations.get(id);
                  if (loc)
                    startDrag(
                      { kind: "folder", id, libraryId: loc.libraryId },
                      event,
                    );
                }}
                onDragOver={(_id, event) => acceptDrop(event)}
                onDrop={(id, event) => {
                  const loc = nodeLocations.get(id);
                  if (loc) void drop(event, loc.libraryId, loc.folderId);
                }}
              />
              {!filterTree(nodes).length && (
                <p className="knowledge-nav-empty">
                  {treeQuery
                    ? t("No matching folders")
                    : data?.area === "shared"
                      ? t("No shared libraries")
                      : t("No libraries in this project")}
                </p>
              )}
            </div>
            <footer className="knowledge-nav-footer">
              <Button
                size="small"
                variant="quiet"
                disabled={!library}
                onClick={() => setSettings(true)}
              >
                <Settings2 size={14} /> {t("Retrieval settings")}
              </Button>
              <span>
                {data?.area === "shared"
                  ? t("All projects")
                  : t("Current project")}
              </span>
            </footer>
          </aside>
        )}
        <section className="knowledge-content">
          <header className="knowledge-header">
            {!sidebarOpen && (
              <Tooltip content={t("Expand navigation")}>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t("Expand navigation")}
                  onClick={() => setSidebarOpen(true)}
                >
                  <PanelLeft size={16} />
                </Button>
              </Tooltip>
            )}
            <div className="knowledge-breadcrumb">
              {library ? (
                <>
                  <Button
                    variant="quiet"
                    size="small"
                    onClick={() => void selectLibrary(library.id)}
                  >
                    {library.name}
                  </Button>
                  <Menu
                    label={t("Switch library")}
                    className="knowledge-library-switch"
                    triggerContent={
                      <>
                        <ChevronDown size={13} />
                      </>
                    }
                    items={(data?.libraries ?? [])
                      .filter((item) => item.area === data?.area)
                      .map((item) => ({
                        label: item.name,
                        checked: item.id === library.id,
                        onSelect: () => void selectLibrary(item.id),
                      }))}
                  />
                  {path.map((folder) => (
                    <React.Fragment key={folder.id}>
                      <ChevronRight size={12} />
                      <Button
                        variant="quiet"
                        size="small"
                        onClick={() => void openFolder(folder.id)}
                      >
                        {folder.name}
                      </Button>
                    </React.Fragment>
                  ))}
                </>
              ) : (
                <span>
                  {data?.area === "shared"
                    ? t("Shared libraries")
                    : t("Project libraries")}
                </span>
              )}
            </div>
            <Tooltip
              content={`${t("Search knowledge")} (${shortcutModifier}+F)`}
            >
              <form
                className="knowledge-content-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  search();
                }}
              >
                <Input
                  ref={searchInput}
                  label={t("Search knowledge")}
                  aria-keyshortcuts="Control+F Meta+F"
                  hideLabel
                  leftIcon={<Search size={14} />}
                  value={c.query}
                  onChange={c.setQuery}
                  placeholder={t("Search project and shared files")}
                  disabled={c.working}
                />
              </form>
            </Tooltip>
            <div className="knowledge-header-actions">
              <KnowledgeIndexSummary
                controller={c}
                onSettings={() => setSettings(true)}
              />
              {library && (
                <Menu
                  className="knowledge-new-menu"
                  label={t("New")}
                  triggerContent={
                    <>
                      <Plus size={14} />
                      <span>{t("New")}</span>
                      <ChevronDown size={12} />
                    </>
                  }
                  items={[
                    {
                      label: t("New document"),
                      icon: FilePlus2,
                      disabled: c.working,
                      onSelect: () => void createDocument(),
                    },
                    {
                      label: t("New folder"),
                      icon: FolderPlus,
                      disabled: c.working,
                      onSelect: () => makeFolder(),
                    },
                    {
                      label: t("New library"),
                      icon: BookOpen,
                      separatorBefore: true,
                      disabled: c.working,
                      onSelect: () => makeLibrary(),
                    },
                  ]}
                />
              )}
              <Menu
                className="knowledge-upload-menu"
                label={t("Upload")}
                disabled={!library || c.working}
                triggerContent={
                  <>
                    <Upload size={15} />
                    <span>{t("Upload")}</span>
                    <ChevronDown size={12} />
                  </>
                }
                items={uploadActions}
              />
              {library && (
                <Menu
                  className="knowledge-action-menu"
                  label={t("Library actions")}
                  items={[
                    {
                      label: t("New document"),
                      icon: FilePlus2,
                      onSelect: () => void createDocument(),
                    },
                    {
                      label: t("Retrieval settings"),
                      icon: Settings2,
                      onSelect: () => setSettings(true),
                    },
                    ...libraryActions(library.id).slice(2),
                  ]}
                />
              )}
              <input
                className="knowledge-hidden"
                ref={input}
                type="file"
                multiple
                aria-label={t("Upload files")}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void c.importFiles(files).then((ok) => {
                    if (ok) browsing();
                  });
                }}
              />
              <input
                className="knowledge-hidden"
                ref={folderInput}
                type="file"
                multiple
                {...{ webkitdirectory: "", directory: "" }}
                aria-label={t("Upload folder")}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void c.importFiles(files).then((ok) => {
                    if (ok) browsing();
                  });
                }}
              />
            </div>
          </header>
          {c.notice && (
            <div role="alert" className="knowledge-notice">
              <span>{c.notice}</span>
              <Button
                variant="quiet"
                size="icon"
                aria-label={t("Dismiss notice")}
                onClick={() => c.setNotice("")}
              >
                <X size={14} />
              </Button>
            </div>
          )}
          {c.progress && (
            <div className="knowledge-import-progress" role="status">
              <span>
                {c.progress.phase} · {c.progress.name}
              </span>
              {c.progress.percent !== undefined && (
                <>
                  <progress value={c.progress.percent} max={100} />
                  <span>{c.progress.percent}%</span>
                </>
              )}
            </div>
          )}
          {!data ? (
            <div className="knowledge-empty-start">
              <BookOpen size={36} strokeWidth={1} />
              <h2>{t("Open a project first")}</h2>
            </div>
          ) : !library ? (
            <div className="knowledge-empty-start">
              <BookOpen size={40} strokeWidth={1} />
              <h2>
                {data.area === "shared"
                  ? t("Create a shared library")
                  : t("Create your first library")}
              </h2>
              <p>
                {data.area === "shared"
                  ? t(
                      "Organize shared resources for search across all projects.",
                    )
                  : t("Organize folders and documents in each library.")}
              </p>
              <Button
                variant="primary"
                size="small"
                onClick={() => makeLibrary()}
              >
                <Plus size={14} /> {t("New library")}
              </Button>
            </div>
          ) : editor ? (
            <div className="knowledge-editor-layout" data-preview={previewOpen}>
              <section
                className="knowledge-editor"
                aria-label={t("Document editor")}
              >
                <div className="knowledge-editor-toolbar">
                  <Button
                    variant="quiet"
                    size="small"
                    onClick={() => {
                      if (data.selected)
                        void c
                          .run(async () => {
                            await c.act(
                              "openFolder",
                              data.selected!.folderId ?? "",
                            );
                          }, t("Save the current document first."))
                          .then((ok) => {
                            if (ok) browsing();
                          });
                    }}
                  >
                    <ArrowLeft size={14} /> {t("Back to files")}
                  </Button>
                  <div>
                    {data.vector.documents[data.selected!.id] && (
                      <IndexingStatusBadge
                        {...data.vector.documents[data.selected!.id]!}
                        status={
                          c.dirty && data.vector.model
                            ? "pending"
                            : data.vector.documents[data.selected!.id]!.status
                        }
                      />
                    )}
                    <span role="status">
                      {c.saving
                        ? t("Saving…")
                        : c.dirty
                          ? t("Unsaved changes")
                          : t("Saved")}
                    </span>
                    <Tooltip content={t("Markdown preview")}>
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label={t("Markdown preview")}
                        aria-pressed={previewOpen}
                        onClick={() => setPreviewOpen(!previewOpen)}
                      >
                        <PanelRight size={15} />
                      </Button>
                    </Tooltip>
                    <Tooltip content={`${t("Save")} (${shortcutModifier}+S)`}>
                      <Button
                        size="small"
                        variant="quiet"
                        aria-keyshortcuts="Control+S Meta+S"
                        disabled={!c.dirty || c.saving || !c.editorReady}
                        onClick={() => void c.save()}
                      >
                        {t("Save")}
                      </Button>
                    </Tooltip>
                    <Menu
                      className="knowledge-action-menu"
                      label={t("Document actions")}
                      items={[
                        ...(data.selected?.original
                          ? [
                              {
                                label: t("Preview original"),
                                onSelect: () => void c.previewOriginal(),
                              },
                              {
                                label: t("Download original"),
                                onSelect: () => void c.downloadOriginal(),
                              },
                            ]
                          : []),
                        {
                          label: t("Export Markdown"),
                          icon: Download,
                          onSelect: () => c.exportDocument("md"),
                        },
                        {
                          label: t("Export JSON"),
                          onSelect: () => c.exportDocument("json"),
                          disabled: !c.draft?.blocks,
                        },
                        ...documentActions(
                          data.documents.find(
                            (doc) => doc.id === data.selected!.id,
                          )!,
                        ).slice(1),
                      ]}
                    />
                  </div>
                </div>
                <editor.DocumentContext.Provider
                  value={{
                    documents: data.documents,
                    open: (id) => {
                      void openDocument(id);
                    },
                  }}
                >
                  <editor.EditorBoundary
                    t={t}
                    key={c.draft!.id + ":" + c.revision + ":" + c.locale}
                    onError={(message) => {
                      c.setEditorReady(false);
                      c.setNotice(message);
                    }}
                  >
                    <editor.BlockEditor
                      title={
                        <Input
                          label={t("Title")}
                          hideLabel
                          className="knowledge-title"
                          placeholder={t("Untitled document")}
                          value={c.draft!.title}
                          maxLength={c.titleLimit}
                          onChange={(title) =>
                            c.updateDraft({ ...c.draft!, title })
                          }
                        />
                      }
                      content={c.draft!.content}
                      blocks={c.draft!.blocks}
                      theme={theme}
                      focusBlock={c.focusBlock}
                      onReady={c.setEditorReady}
                      onSave={() => void c.save()}
                      onComposingChange={c.setComposing}
                      uploadFile={c.uploadAsset}
                      resolveFileUrl={c.resolveAsset}
                      onError={c.setNotice}
                      onChange={(blocks, content) =>
                        c.updateDraft({
                          ...c.draft!,
                          blocks,
                          content,
                          blockFormatVersion: BLOCK_FORMAT_VERSION,
                        })
                      }
                    />
                  </editor.EditorBoundary>
                </editor.DocumentContext.Provider>
                <footer className="knowledge-editor-footer">
                  <span>
                    {c.draft!.content.length.toLocaleString()} {t("characters")}
                  </span>
                  <span>{t("Autosave")}</span>
                </footer>
              </section>
              {previewOpen && (
                <aside
                  className="knowledge-preview"
                  aria-label={t("Markdown preview")}
                >
                  <header>
                    <strong>{t("Markdown preview")}</strong>
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={t("Close preview")}
                      onClick={() => setPreviewOpen(false)}
                    >
                      <X size={14} />
                    </Button>
                  </header>
                  <KnowledgeMarkdown
                    content={c.draft!.content}
                    resolveAsset={c.resolveAsset}
                  />
                </aside>
              )}
            </div>
          ) : mode === "search" ? (
            <section
              className="knowledge-search-results"
              aria-label={t("Search results")}
            >
              <div className="knowledge-section-heading">
                <h2>
                  {t("Search results")} <small>{data.matches.length}</small>
                </h2>
                <Button variant="quiet" size="small" onClick={browsing}>
                  {t("Back to folder")}
                </Button>
              </div>
              <p className="knowledge-query-label">{data.query}</p>
              {data.matches.length ? (
                data.matches.map((match, index) => (
                  <Button
                    variant="quiet"
                    className="knowledge-search-result"
                    key={match.documentId + ":" + index}
                    onClick={() =>
                      void openDocument(
                        match.documentId,
                        match.library,
                        match.blockId,
                      )
                    }
                  >
                    <strong>{match.title}</strong>
                    <small>
                      {match.libraryName} ·{" "}
                      {match.sourceLocation ||
                        t("Line") + match.line + t("line")}
                    </small>
                    <span>{match.excerpt}</span>
                  </Button>
                ))
              ) : (
                <p className="knowledge-empty-message">
                  {t("No matching resources. Try another keyword.")}
                </p>
              )}
            </section>
          ) : (
            <section
              className="knowledge-browser"
              aria-label={t("File browser")}
              data-drag-over={dragOver}
              onDragOver={(event) => {
                acceptDrop(event);
                if (event.dataTransfer.types.includes("Files"))
                  setDragOver(true);
              }}
              onDragLeave={(event) => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                )
                  setDragOver(false);
              }}
              onDrop={(event) => void drop(event)}
            >
              <LibraryFileBrowser
                items={files}
                view={fileView}
                onViewChange={(view) => {
                  setFileView(view);
                  try {
                    localStorage.setItem("yomni.knowledge.file-view", view);
                  } catch {}
                }}
                selectedIds={selection}
                onSelectionChange={setSelection}
                onOpen={(id) => {
                  if (displayedFolders.some((folder) => folder.id === id))
                    void openFolder(id);
                  else void openDocument(id);
                }}
                disabled={c.working}
                selectionActions={
                  <Menu
                    label={t("Selected item actions")}
                    className="knowledge-selection-menu"
                    triggerContent={
                      <>
                        <span>{t("Actions")}</span>
                        <ChevronDown size={12} />
                      </>
                    }
                    items={[
                      ...(selectedFiles.length === 1
                        ? [
                            {
                              label: t("Open"),
                              onSelect: () => {
                                const file = selectedFiles[0]!;
                                if (file.kind === "folder")
                                  void openFolder(file.id);
                                else void openDocument(file.id);
                              },
                            },
                          ]
                        : []),
                      {
                        label: t("Move to…"),
                        disabled: c.working,
                        onSelect: () => selectionOperation("move"),
                      },
                      ...(selectedFiles.every(
                        (file) => file.kind === "document",
                      )
                        ? [
                            {
                              label: t("Copy to…"),
                              disabled: c.working,
                              onSelect: () => selectionOperation("copy"),
                            },
                          ]
                        : []),
                      {
                        label: t("Delete"),
                        shortcut: "Delete",
                        danger: true,
                        separatorBefore: true,
                        disabled: c.working,
                        onSelect: () => selectionOperation("delete"),
                      },
                    ]}
                  />
                }
                blankActions={[
                  ...uploadActions,
                  {
                    label: t("New folder"),
                    icon: FolderPlus,
                    separatorBefore: true,
                    onSelect: () => makeFolder(),
                  },
                  {
                    label: t("New document"),
                    icon: FilePlus2,
                    onSelect: () => void createDocument(),
                  },
                  {
                    label: t("Select all"),
                    shortcut: `${shortcutModifier}+A`,
                    disabled: !files.length,
                    onSelect: () =>
                      setSelection(new Set(files.map((file) => file.id))),
                  },
                ]}
                onDeleteSelection={() => selectionOperation("delete")}
                onRenameSelection={(id) => {
                  const file = files.find((file) => file.id === id)!;
                  setOperation({
                    kind: file.kind,
                    action: "rename",
                    id,
                    name: file.name,
                    libraryId: library.id,
                    version: data.documents.find((doc) => doc.id === id)
                      ?.version,
                  });
                }}
                actions={(item, targets) =>
                  targets.length > 1
                    ? bulkActions(targets)
                    : item.kind === "folder"
                      ? folderActions(item.id, data.libraryId, true)
                      : documentActions(
                          data.documents.find((doc) => doc.id === item.id)!,
                          true,
                        )
                }
                sortBy={sortBy}
                descending={descending}
                onSort={(key) => {
                  setDescending(
                    key === sortBy ? !descending : key === "updated",
                  );
                  setSortBy(key);
                }}
                onDragStart={(id, event) => {
                  const item = files.find((file) => file.id === id)!;
                  startDrag(
                    {
                      kind: item.kind,
                      id,
                      libraryId: library.id,
                      version: data.documents.find((doc) => doc.id === id)
                        ?.version,
                    },
                    event,
                  );
                }}
                onDragOver={(_id, event) => acceptDrop(event)}
                onDrop={(id, event) => void drop(event, library.id, id)}
                empty={
                  <>
                    <div className="knowledge-empty-icon">
                      <Upload size={27} strokeWidth={1.3} />
                    </div>
                    <h2>{t("This folder is empty")}</h2>
                    <p>{t("Drop files here or upload your resources")}</p>
                    <div className="knowledge-empty-actions">
                      <Button
                        variant="primary"
                        size="small"
                        disabled={c.working}
                        onClick={() => input.current?.click()}
                      >
                        <Upload size={14} />

                        {t("Upload files")}
                      </Button>
                      <Button
                        variant="quiet"
                        size="small"
                        disabled={c.working}
                        onClick={() => void createDocument()}
                      >
                        <FilePlus2 size={14} />

                        {t("New document")}
                      </Button>
                    </div>
                  </>
                }
              />
              {dragOver && (
                <div className="knowledge-drop-overlay">
                  <Upload size={28} />
                  <span>{t("Drop files into this folder")}</span>
                </div>
              )}
            </section>
          )}
        </section>
        <FileDialog
          operation={operation}
          controller={c}
          onClose={() => setOperation(undefined)}
          onComplete={() => {
            setSelection(new Set());
            browsing();
          }}
        />
        <RetrievalSettings
          controller={c}
          open={settings}
          onClose={() => setSettings(false)}
        />
        {c.preview?.kind === "pdf" && (
          <PdfPreview
            readers={c.readers}
            bytes={c.preview.bytes}
            onClose={() => c.setPreview(undefined)}
          />
        )}
        {c.preview?.kind === "image" && (
          <Dialog
            open
            title={t("Original preview")}
            onOpenChange={(open) => {
              if (!open) c.setPreview(undefined);
            }}
            footer={
              <Button size="small" onClick={() => c.setPreview(undefined)}>
                {t("Close")}
              </Button>
            }
          >
            <div className="knowledge-pdf-preview">
              <img src={c.preview.url} alt={t("Original image")} />
            </div>
          </Dialog>
        )}
        {c.preview?.kind === "text" && (
          <Dialog
            open
            title={t("Original text preview")}
            onOpenChange={(open) => {
              if (!open) c.setPreview(undefined);
            }}
            footer={
              <Button size="small" onClick={() => c.setPreview(undefined)}>
                {t("Close")}
              </Button>
            }
          >
            <pre className="knowledge-source-text">{c.preview.text}</pre>
          </Dialog>
        )}
      </main>
    </UiProvider>
  );
}
