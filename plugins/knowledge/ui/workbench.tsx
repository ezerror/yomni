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
} from "@anypal/ui";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  FolderPlus,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { KnowledgeMarkdown } from "./editor/markdown-preview.tsx";
import { BLOCK_FORMAT_VERSION } from "../src/blocks.ts";
import { descendants, folderPath } from "../src/tree.ts";
import type { LibraryArea } from "../src/libraries.ts";
import type { DocumentSummary } from "../src/view.ts";
import { DocumentContext } from "./editor/blocks.tsx";
import { BlockEditor, EditorBoundary } from "./editor/block-editor.tsx";
import { PdfPreview } from "./pdf-preview.tsx";
import { useKnowledge } from "./use-knowledge.ts";
import { RetrievalSettings } from "./retrieval-settings.tsx";
import { FileDialog, type FileOperation } from "./file-dialog.tsx";
import type { WorkbenchApi } from "./host-api.ts";
import { KnowledgeIndexSummary } from "./index-status.tsx";

const dragType = "application/x-pal-knowledge";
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
  overlayRoot,
}: {
  api: WorkbenchApi;
  overlayRoot?: HTMLElement | undefined;
}) {
  const c = useKnowledge(api),
    data = c.data;
  const [mode, setMode] = useState<"browse" | "editor" | "search">("browse");
  const [operation, setOperation] = useState<FileOperation>();
  const [settings, setSettings] = useState(false),
    [previewOpen, setPreviewOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [fileView, setFileView] = useState<LibraryFileView>(() => {
    try {
      return localStorage.getItem("pal.knowledge.file-view") === "grid"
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
  useEffect(() => {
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
      }, "无法打开目录，请刷新后重试。")
    )
      browsing();
  };
  const openFolder = (id: string) => perform("openFolder", id);
  const selectLibrary = (id: string) => perform("selectLibrary", id);
  const openDocument = async (
    id: string,
    libraryId = data?.libraryId,
    blockId?: string,
  ) => {
    if (await c.navigate(id, libraryId, blockId)) {
      setMode("editor");
      setPreviewOpen(false);
    }
  };
  const createDocument = async (
    libraryId = data?.libraryId,
    parentId = data?.folderId ?? "",
  ) => {
    if (
      await c.run(async () => {
        if (libraryId !== data?.libraryId)
          await c.act("selectLibrary", libraryId);
        await c.act("openFolder", parentId);
        await c.act("create");
      }, "无法新建文档，请重新打开目录后重试。")
    )
      setMode("editor");
  };
  const makeLibrary = (area: LibraryArea = data?.area ?? "project") =>
    setOperation({ kind: "library", action: "create", area });
  const makeFolder = (
    libraryId = data?.libraryId,
    parentId = data?.folderId ?? "",
  ) => setOperation({ kind: "folder", action: "create", libraryId, parentId });
  const documentActions = (doc: DocumentSummary): MenuItem[] => [
    {
      label: "打开",
      icon: FileText,
      onSelect: () => void openDocument(doc.id),
    },
    ...(data?.vector.documents[doc.id]?.status === "failed" ? [{
      label: "重试索引",
      onSelect: () => void c.run(async () => { await c.act("retryDocument", doc.id); }, "重试失败，请检查模型连接。"),
    }] : []),
    ...(["rename", "move", "copy"] as const).map((action) => ({
      label: { rename: "重命名", move: "移动到…", copy: "复制到…" }[action],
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
      label: "删除",
      icon: Trash2,
      danger: true,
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
  ): MenuItem[] => {
    const item = data?.libraries
      .find((item) => item.id === libraryId)
      ?.folders.find((folder) => folder.id === id);
    return [
      {
        label: "新建文档",
        icon: FilePlus2,
        onSelect: () => void createDocument(libraryId, id),
      },
      {
        label: "新建文件夹",
        icon: FolderPlus,
        onSelect: () => makeFolder(libraryId, id),
      },
      ...(["rename", "move", "delete"] as const).map((action) => ({
        label: { rename: "重命名", move: "移动到…", delete: "删除" }[action],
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
        label: "新建文档",
        icon: FilePlus2,
        onSelect: () => void createDocument(id, ""),
      },
      {
        label: "新建文件夹",
        icon: FolderPlus,
        onSelect: () => makeFolder(id, ""),
      },
      {
        label: "重命名",
        onSelect: () =>
          setOperation({
            kind: "library",
            action: "rename",
            id,
            name: item?.name,
          }),
      },
      {
        label: "删除知识库",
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
    const files = Array.from(event.dataTransfer.files);
    if (files.length) {
      if (await c.importFiles(files, libraryId, folderId)) browsing();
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
      c.setNotice("文件夹可以在同一知识库内移动；跨库整理可移动或复制文档。");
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
    }, "移动未全部完成，请检查目标目录是否存在同名内容，再重试剩余项目。");
    if (ok) {
      setSelection(new Set());
      browsing();
    }
  };
  const displayedFolders = (data?.folders ?? [])
    .filter((item) => item.parentId === data?.folderId)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "zh-CN") *
        (sortBy === "name" && descending ? -1 : 1),
    );
  const displayedDocuments = (data?.documents ?? [])
    .filter((doc) => (doc.folderId ?? "") === (data?.folderId ?? ""))
    .sort(
      (a, b) =>
        (sortBy === "name"
          ? a.title.localeCompare(b.title, "zh-CN")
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
      updated: new Date(doc.updatedAt).toLocaleDateString("zh-CN"),
      source: doc.source,
      size: sizeLabel(doc.size),
      status: data?.vector.documents[doc.id] ? <IndexingStatusBadge {...data.vector.documents[doc.id]!} /> : undefined,
    })),
  ];
  const selectedFiles = files.filter((file) => selection.has(file.id));
  const selectionOperation = (action: "move" | "copy" | "delete") =>
    setOperation({
      kind: "selection",
      action,
      libraryId: data?.libraryId,
      name: selectedFiles.map((file) => file.name).join("、"),
      items: selectedFiles.map((file) => ({
        id: file.id,
        kind: file.kind,
        version: data?.documents.find((doc) => doc.id === file.id)?.version,
      })),
    });
  const search = () => {
    if (!c.query.trim()) return;
    setMode("search");
    void c.run(async () => {
      await c.act("search", c.query);
    }, "搜索失败，请稍后重试。");
  };
  const editing =
    mode === "editor" &&
    data?.selected &&
    c.draft &&
    c.draft.id === data.selected.id;
  const colors = Object.fromEntries(
    Object.entries(c.snapshot?.theme?.colors ?? {}).map(([key, value]) => [
      "--mu-" + key,
      value,
    ]),
  ) as React.CSSProperties;
  const theme = c.snapshot?.theme?.mode === "dark" ? "dark" : "light";
  if (!c.snapshot)
    return (
      <div role="status" className="knowledge-initial">
        正在加载知识库…
      </div>
    );
  return (
    <UiProvider
      theme={theme}
      density="compact"
      style={{ ...colors, height: "100%", minHeight: 0 }}
      portalContainer={overlayRoot}
    >
      <main
        className="knowledge-workbench"
        data-sidebar={sidebarOpen}
        aria-busy={c.working}
      >
        {sidebarOpen && (
          <aside className="knowledge-navigation" aria-label="知识库导航">
            <header className="knowledge-nav-header">
              <h1>知识库</h1>
              <Tooltip content="新建知识库">
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label="新建知识库"
                  onClick={() => makeLibrary()}
                >
                  <Plus size={17} />
                </Button>
              </Tooltip>
              <Tooltip content="收起导航">
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label="收起导航"
                  onClick={() => setSidebarOpen(false)}
                >
                  <PanelLeft size={15} />
                </Button>
              </Tooltip>
            </header>
            <div className="knowledge-nav-search">
              <Input
                label="筛选目录"
                disabled={c.working}
                hideLabel
                leftIcon={<Search size={15} />}
                value={treeQuery}
                onChange={setTreeQuery}
                placeholder="查找知识库或文件夹"
              />
              {treeQuery && (
                <Button
                  className="knowledge-search-submit"
                  variant="quiet"
                  size="icon"
                  aria-label="清除目录筛选"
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
              <TabsList aria-label="知识库分区">
                <TabsTrigger value="project" disabled={c.working}>
                  项目
                </TabsTrigger>
                <TabsTrigger value="shared" disabled={c.working}>
                  共享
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
                        }, "无法打开目录，请刷新后重试。")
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
                    ? "没有匹配的目录"
                    : data?.area === "shared"
                      ? "还没有共享知识库"
                      : "当前项目还没有知识库"}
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
                <Settings2 size={14} /> 检索设置
              </Button>
              <span>
                {data?.area === "shared" ? "所有项目可用" : "当前项目"}
              </span>
            </footer>
          </aside>
        )}
        <section className="knowledge-content">
          <header className="knowledge-header">
            {!sidebarOpen && (
              <Tooltip content="展开导航">
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label="展开导航"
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
                    label="切换知识库"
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
                  {data?.area === "shared" ? "共享知识库" : "项目知识库"}
                </span>
              )}
            </div>
            <form
              className="knowledge-content-search"
              onSubmit={(event) => {
                event.preventDefault();
                search();
              }}
            >
              <Input
                label="搜索知识库"
                hideLabel
                leftIcon={<Search size={14} />}
                value={c.query}
                onChange={c.setQuery}
                placeholder="搜索项目和共享资料"
                disabled={c.working}
              />
              <Tooltip content="搜索资料">
                <Button
                  type="submit"
                  variant="quiet"
                  size="icon"
                  aria-label="搜索"
                  disabled={c.working || !c.query.trim()}
                >
                  <Search size={14} />
                </Button>
              </Tooltip>
            </form>
            <div className="knowledge-header-actions">
              <KnowledgeIndexSummary controller={c} onSettings={() => setSettings(true)} />
              {library && (
                <Menu
                  className="knowledge-new-menu"
                  label="新建"
                  triggerContent={
                    <>
                      <Plus size={14} />
                      <span>新建</span>
                      <ChevronDown size={12} />
                    </>
                  }
                  items={[
                    {
                      label: "新建文档",
                      icon: FilePlus2,
                      disabled: c.working,
                      onSelect: () => void createDocument(),
                    },
                    {
                      label: "新建文件夹",
                      icon: FolderPlus,
                      disabled: c.working,
                      onSelect: () => makeFolder(),
                    },
                    {
                      label: "新建知识库",
                      icon: BookOpen,
                      separatorBefore: true,
                      disabled: c.working,
                      onSelect: () => makeLibrary(),
                    },
                  ]}
                />
              )}
              <Button
                variant="primary"
                size="small"
                disabled={!library || c.working}
                onClick={() => input.current?.click()}
              >
                <Upload size={15} /> 上传
              </Button>
              {library && (
                <Menu
                  className="knowledge-action-menu"
                  label="知识库操作"
                  items={[
                    {
                      label: "新建文档",
                      icon: FilePlus2,
                      onSelect: () => void createDocument(),
                    },
                    {
                      label: "检索设置",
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
                aria-label="上传文件"
                accept=".md,.markdown,.txt,.rst,.yaml,.yml,.jsonl,.json,.pdf,.png,.jpg,.jpeg,.webp,.docx,.pptx,.xlsx,.xlsm,.xls,.csv,.tsv,.html,.htm"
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
                aria-label="关闭提示"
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
              <h2>请先打开项目</h2>
            </div>
          ) : !library ? (
            <div className="knowledge-empty-start">
              <BookOpen size={40} strokeWidth={1} />
              <h2>
                {data.area === "shared"
                  ? "创建共享知识库"
                  : "创建你的第一个知识库"}
              </h2>
              <p>
                {data.area === "shared"
                  ? "将通用资料整理成知识库，供所有项目检索。"
                  : "每个知识库独立整理文件夹和文档。"}
              </p>
              <Button
                variant="primary"
                size="small"
                onClick={() => makeLibrary()}
              >
                <Plus size={14} /> 新建知识库
              </Button>
            </div>
          ) : editing ? (
            <div className="knowledge-editor-layout" data-preview={previewOpen}>
              <section className="knowledge-editor" aria-label="文档编辑器">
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
                          }, "请先保存当前文档。")
                          .then((ok) => {
                            if (ok) browsing();
                          });
                    }}
                  >
                    <ArrowLeft size={14} /> 返回文件
                  </Button>
                  <div>
                    {data.vector.documents[data.selected!.id] && <IndexingStatusBadge
                      {...data.vector.documents[data.selected!.id]!}
                      status={c.dirty && data.vector.model ? "pending" : data.vector.documents[data.selected!.id]!.status}
                    />}
                    <span role="status">
                      {c.saving
                        ? "正在保存…"
                        : c.dirty
                          ? "有未保存的修改"
                          : "已保存"}
                    </span>
                    <Tooltip content="Markdown 预览">
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label="Markdown 预览"
                        aria-pressed={previewOpen}
                        onClick={() => setPreviewOpen(!previewOpen)}
                      >
                        <PanelRight size={15} />
                      </Button>
                    </Tooltip>
                    <Button
                      size="small"
                      variant="quiet"
                      disabled={!c.dirty || c.saving || !c.editorReady}
                      onClick={() => void c.save()}
                    >
                      保存
                    </Button>
                    <Menu
                      className="knowledge-action-menu"
                      label="文档操作"
                      items={[
                        ...(data.selected?.original
                          ? [
                              {
                                label: "预览原文件",
                                onSelect: () => void c.previewOriginal(),
                              },
                              {
                                label: "下载原文件",
                                onSelect: () => void c.downloadOriginal(),
                              },
                            ]
                          : []),
                        {
                          label: "导出 Markdown",
                          icon: Download,
                          onSelect: () => c.exportDocument("md"),
                        },
                        {
                          label: "导出 JSON",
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
                <DocumentContext.Provider
                  value={{
                    documents: data.documents,
                    open: (id) => {
                      void openDocument(id);
                    },
                  }}
                >
                  <EditorBoundary
                    key={c.draft!.id + ":" + c.revision}
                    onError={(message) => {
                      c.setEditorReady(false);
                      c.setNotice(message);
                    }}
                  >
                    <BlockEditor
                      title={
                        <Input
                          label="标题"
                          hideLabel
                          className="knowledge-title"
                          placeholder="未命名文档"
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
                  </EditorBoundary>
                </DocumentContext.Provider>
                <footer className="knowledge-editor-footer">
                  <span>{c.draft!.content.length.toLocaleString()} 字符</span>
                  <span>自动保存</span>
                </footer>
              </section>
              {previewOpen && (
                <aside className="knowledge-preview" aria-label="Markdown 预览">
                  <header>
                    <strong>Markdown 预览</strong>
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label="关闭预览"
                      onClick={() => setPreviewOpen(false)}
                    >
                      <X size={14} />
                    </Button>
                  </header>
                  <KnowledgeMarkdown content={c.draft!.content} resolveAsset={c.resolveAsset} />
                </aside>
              )}
            </div>
          ) : mode === "search" ? (
            <section className="knowledge-search-results" aria-label="检索结果">
              <div className="knowledge-section-heading">
                <h2>
                  搜索结果 <small>{data.matches.length}</small>
                </h2>
                <Button variant="quiet" size="small" onClick={browsing}>
                  返回目录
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
                      {match.sourceLocation || "第 " + match.line + " 行"}
                    </small>
                    <span>{match.excerpt}</span>
                  </Button>
                ))
              ) : (
                <p className="knowledge-empty-message">
                  没有找到相关资料，换个关键词试试。
                </p>
              )}
            </section>
          ) : (
            <section
              className="knowledge-browser"
              aria-label="文件浏览"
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
                    localStorage.setItem("pal.knowledge.file-view", view);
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
                    label="所选项目操作"
                    className="knowledge-selection-menu"
                    triggerContent={
                      <>
                        <span>操作</span>
                        <ChevronDown size={12} />
                      </>
                    }
                    items={[
                      ...(selectedFiles.length === 1
                        ? [
                            {
                              label: "打开",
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
                        label: "移动到…",
                        disabled: c.working,
                        onSelect: () => selectionOperation("move"),
                      },
                      ...(selectedFiles.every(
                        (file) => file.kind === "document",
                      )
                        ? [
                            {
                              label: "复制到…",
                              disabled: c.working,
                              onSelect: () => selectionOperation("copy"),
                            },
                          ]
                        : []),
                      {
                        label: "删除",
                        danger: true,
                        separatorBefore: true,
                        disabled: c.working,
                        onSelect: () => selectionOperation("delete"),
                      },
                    ]}
                  />
                }
                actions={(item) =>
                  item.kind === "folder"
                    ? folderActions(item.id)
                    : documentActions(
                        data.documents.find((doc) => doc.id === item.id)!,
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
                    <h2>这个文件夹还是空的</h2>
                    <p>将文件拖到这里，或上传你的资料</p>
                    <div className="knowledge-empty-actions">
                      <Button
                        variant="primary"
                        size="small"
                        disabled={c.working}
                        onClick={() => input.current?.click()}
                      >
                        <Upload size={14} />
                        上传文件
                      </Button>
                      <Button
                        variant="quiet"
                        size="small"
                        disabled={c.working}
                        onClick={() => void createDocument()}
                      >
                        <FilePlus2 size={14} />
                        新建文档
                      </Button>
                    </div>
                  </>
                }
              />
              {dragOver && (
                <div className="knowledge-drop-overlay">
                  <Upload size={28} />
                  <span>释放文件，上传到当前文件夹</span>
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
            parser={c.parser}
            bytes={c.preview.bytes}
            onClose={() => c.setPreview(undefined)}
          />
        )}
        {c.preview?.kind === "image" && (
          <Dialog
            open
            title="原文件预览"
            onOpenChange={(open) => {
              if (!open) c.setPreview(undefined);
            }}
            footer={
              <Button size="small" onClick={() => c.setPreview(undefined)}>
                关闭
              </Button>
            }
          >
            <div className="knowledge-pdf-preview">
              <img src={c.preview.url} alt="原文件图片" />
            </div>
          </Dialog>
        )}
        {c.preview?.kind === "text" && (
          <Dialog
            open
            title="原文件文字预览"
            onOpenChange={(open) => {
              if (!open) c.setPreview(undefined);
            }}
            footer={
              <Button size="small" onClick={() => c.setPreview(undefined)}>
                关闭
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
