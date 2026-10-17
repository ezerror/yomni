import React, {
  useEffect,
  useRef,
  useState,
  createContext,
  useContext,
  type ButtonHTMLAttributes,
} from "react";
import { Tooltip } from "@pal/ui/tooltip";
import "@pal/ui/tooltip.css";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, lineNumbers, Decoration } from "@codemirror/view";
import {
  ReviewScopeMenu,
  ReviewOptionsMenu,
  ReviewBranchMenu,
} from "./ReviewMenus";
import { diffTheme } from "./diff-theme";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { MergeView, unifiedMergeView, diff } from "@codemirror/merge";
import { FileMinusIcon as FileDiff } from "@phosphor-icons/react/dist/csr/FileMinus";
import { CaretLeftIcon as ChevronLeft } from "@phosphor-icons/react/dist/csr/CaretLeft";
import { CaretRightIcon as ChevronRight } from "@phosphor-icons/react/dist/csr/CaretRight";
import { TreeStructureIcon as FolderTree } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { ArrowsClockwiseIcon as RefreshCw } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import { MagnifyingGlassIcon as Search } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { ArrowSquareOutIcon as SquareArrowOutUpRight } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { CaretDownIcon as ChevronDown } from "@phosphor-icons/react/dist/csr/CaretDown";
import { FileTextIcon as FileText } from "@phosphor-icons/react/dist/csr/FileText";
import { ImageIcon as Image } from "@phosphor-icons/react/dist/csr/Image";

import { FileNavigationTree, FileTypeIcon } from "@pal/ui/files";
import type { PluginFrontendApi, PluginSurfaceSnapshot } from "@pal/contracts";
import type { RunChangedFile } from "@pal/plugin-sdk";
import { ColumnsIcon as Columns2 } from "@phosphor-icons/react/dist/csr/Columns";
import { RowsIcon as Rows } from "@phosphor-icons/react/dist/csr/Rows";
import { ArrowsLeftRightIcon as AutoDiff } from "@phosphor-icons/react/dist/csr/ArrowsLeftRight";
import { NavigationResize } from "./NavigationResize";
import { RenderedPreview, supportsPreview } from "./RenderedPreview";

type FileChange = RunChangedFile & {
  before?: string;
  after?: string;
  beforeImage?: string;
  afterImage?: string;
};
const ReviewTheme = createContext<"light" | "dark">("light");
function ReviewButton({
  title,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  const theme = useContext(ReviewTheme);
  const button = (
    <button {...props} aria-label={props["aria-label"] ?? title} />
  );
  return title ? (
    <Tooltip content={title} theme={theme}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}
type Data = {
  runId?: string;
  scope?: { kind: string; ref?: string };
  git?: {
    commits: { ref: string; label: string; date?: string }[];
    branches: { ref: string; label: string }[];
    currentBranch: string;
  };
  overview?: FileChange[];
  patch?: string;
  mode: "turn" | "workspace";
  files: RunChangedFile[];
  selected?: FileChange;
  added: number;
  removed: number;
  incomplete?: boolean;
  error?: string;
};
const language = (path: string): Extension => {
  const ext = path.split(".").at(-1)?.toLowerCase();
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs"].includes(ext ?? ""))
    return javascript({
      typescript: ext === "ts" || ext === "tsx",
      jsx: ext === "jsx" || ext === "tsx",
    });
  if (["json", "jsonc"].includes(ext ?? "")) return json();
  if (["css", "scss", "less"].includes(ext ?? "")) return css();
  if (["html", "htm", "vue"].includes(ext ?? "")) return html();
  if (["md", "markdown"].includes(ext ?? "")) return markdown();
  if (ext === "py") return python();
  return [];
};
function Diff({
  file,
  split,
  dark,
  words,
  full,
  whitespace,
}: {
  file: FileChange;
  split: boolean;
  dark: boolean;
  words: boolean;
  full: boolean;
  whitespace: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current || (file.unavailable && file.unavailable !== "complex"))
      return;
    // CodeMirror normalizes line endings. Diff and decorations must share its coordinates.
    const before = (file.before ?? "").replace(/\r\n?/g, "\n");
    const after = (file.after ?? "").replace(/\r\n?/g, "\n");
    const extensions: Extension[] = [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      lineNumbers(),
      language(file.path),
      ...diffTheme(file.path, dark),
    ];
    const common = {
      highlightChanges:
        words && file.status !== "added" && file.status !== "deleted",
      gutter: false,
      ...(full ? {} : { collapseUnchanged: { margin: 3, minSize: 6 } }),
      diffConfig: {
        scanLimit: 2000,
        timeout: 1000,
        ...(whitespace
          ? {
              override: (a: string, b: string) =>
                diff(a, b, { scanLimit: 2000, timeout: 1000 }).filter(
                  (c) =>
                    a.slice(c.fromA, c.toA).replace(/\s/g, "") !==
                    b.slice(c.fromB, c.toB).replace(/\s/g, ""),
                ),
            }
          : {}),
      },
    };
    const changes = diff(before, after, {
      scanLimit: 2000,
      timeout: 1000,
    });
    const wholeLines = (before: boolean): Extension =>
      EditorView.decorations.of((view) => {
        const ranges = [];
        for (const change of changes) {
          const start = before ? change.fromA : change.fromB,
            end = before ? change.toA : change.toB;
          for (let pos = start; pos < end;) {
            const line = view.state.doc.lineAt(pos);
            if (line.from >= start && line.to <= end)
              ranges.push(
                Decoration.line({
                  class: `review-whole-line ${before ? "review-line-deleted" : "review-line-added"}`,
                }).range(line.from),
              );
            const next = line.to + 1;
            if (next <= pos) break;
            pos = next;
          }
        }
        return Decoration.set(ranges, true);
      });
    const singleSide =
      !split && (file.status === "added" || file.status === "deleted");
    const view = split
      ? new MergeView({
          parent: host.current,
          root: host.current.getRootNode() as Document | ShadowRoot,
          a: {
            doc: before,
            extensions: [...extensions, wholeLines(true)],
          },
          b: {
            doc: after,
            extensions: [...extensions, wholeLines(false)],
          },
          ...common,
        })
      : new EditorView({
          parent: host.current,
          doc: singleSide && file.status === "deleted" ? before : after,
          extensions: [
            ...extensions,
            wholeLines(singleSide && file.status === "deleted"),
            ...(singleSide
              ? []
              : [
                  unifiedMergeView({
                    original: before,
                    mergeControls: false,
                    ...common,
                  }),
                ]),
          ],
        });
    return () => view.destroy();
  }, [
    file.path,
    file.before,
    file.after,
    file.unavailable,
    split,
    dark,
    words,
    full,
    whitespace,
  ]);
  return (
    <div
      ref={host}
      className="review-diff"
      data-status={file.status}
      aria-label="File diff"
    />
  );
}
export default function App({
  snapshot,
  api: pal,
  active: panelActive = true,
}: {
  snapshot: PluginSurfaceSnapshot;
  api: PluginFrontendApi;
  active?: boolean;
}) {
  const [local, setLocal] = useState<Data>();
  const data = local ?? (snapshot.view.data as Data | undefined);
  const [canOpenFile, setCanOpenFile] = useState(false);
  useEffect(() => {
    let alive = true;
    let sequence = 0;
    setCanOpenFile(false);
    if (!panelActive) return;
    const refresh = async () => {
      const current = ++sequence;
      try {
        const value = await pal.commands.isAvailable("files.open");
        if (alive && current === sequence) setCanOpenFile(value);
      } catch {
        if (alive && current === sequence) setCanOpenFile(false);
      }
    };
    void refresh();
    const stop = pal.commands.onChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [pal, panelActive]);
  const active = useRef(true);
  const sequence = useRef(0);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      sequence.current++;
    };
  }, []);
  const zh = snapshot?.locale.startsWith("zh") ?? true;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [busy, setBusy] = useState(false),
    [query, setQuery] = useState("");
  const [panelWidth, setPanelWidth] = useState(800),
    [tree, setTree] = useState<boolean>(),
    [mode, setMode] = useState<"split" | "unified">();
  const root = useRef<HTMLDivElement>(null);
  const [navigationWidth, setNavigationWidth] = useState(240);
  const [words, setWords] = useState(true),
    [full, setFull] = useState(false),
    [whitespace, setWhitespace] = useState(false),
    [preview, setPreview] = useState(false);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setLocal(undefined);
  }, [snapshot?.view]);
  useEffect(() => {
    if (!root.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setPanelWidth(entry?.contentRect.width ?? 800),
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  const notify = (text: string, level: "success" | "error") => {
    if (!active.current) return;
    void pal.toast.show({ text, level }).catch((cause) => {
      console.warn("Review toast unavailable", cause);
    });
  };
  const act = async (id: string, value?: string) => {
    setBusy(true);
    const request = ++sequence.current;
    try {
      const result = (await pal.commands.execute("pal.git.review.load", {
        ...(data?.scope ? { scope: data.scope } : {}),
        ...(data?.runId ? { runId: data.runId } : {}),
        ...(data?.selected ? { path: data.selected.path } : {}),
        ...(id === "scope" ? { scope: JSON.parse(value!) } : {}),
        ...(id === "file" ? { path: value } : {}),
      })) as Data;
      if (active.current && request === sequence.current) setLocal(result);
    } catch (cause) {
      if (active.current && request === sequence.current)
        notify(String(cause), "error");
    } finally {
      if (active.current && request === sequence.current) setBusy(false);
    }
  };
  const files = data?.files ?? [],
    file = data?.selected,
    index = files.findIndex((item) => item.path === file?.path);
  const narrow = panelWidth < 720;
  const effectiveNavigationWidth = Math.min(
    navigationWidth,
    Math.max(160, panelWidth * 0.5),
  );
  const showTree = files.length > 1 && (tree ?? !narrow);
  const fileSplit = (item: FileChange) =>
    mode === "split" ||
    (mode === undefined && item.added > 0 && item.removed > 0);
  // Selection can originate in the conversation summary or in this panel.
  useEffect(() => {
    const path = data?.selected?.path;
    if (!path || !data?.overview) return;
    setClosed((previous) =>
      previous[path] ? { ...previous, [path]: false } : previous,
    );
    const frame = requestAnimationFrame(() => {
      const main = root.current?.querySelector<HTMLElement>(".review-main");
      const section = Array.from(
        root.current?.querySelectorAll<HTMLElement>(".review-section") ?? [],
      ).find((element) => element.dataset.file === path);
      if (main && section)
        main.scrollTop +=
          section.getBoundingClientRect().top -
          main.getBoundingClientRect().top;
    });
    return () => cancelAnimationFrame(frame);
  }, [data?.selected?.path, data?.overview, snapshot.view]);
  const scopeLabel = (
    {
      turn: t("上一轮", "Last turn"),
      uncommitted: t("未提交", "Uncommitted"),
      unstaged: t("未暂存", "Unstaged"),
      staged: t("已暂存", "Staged"),
      commit: t("已提交", "Commit"),
      branch: t("分支比较", "Branch comparison"),
    } as Record<string, string>
  )[data?.scope?.kind ?? "turn"];
  const branchTarget = React.useRef<string | undefined>(undefined);
  const scope = (kind: string, ref?: string) => {
    if (kind === "branch") {
      ref = ref ?? branchTarget.current;
      if (ref && !data?.git?.branches.some((item) => item.ref === ref))
        ref = undefined;
      branchTarget.current = ref;
    }
    setClosed({});
    void act("scope", JSON.stringify({ kind, ref }));
  };
  const displayed = data?.overview ?? (file ? [file] : []);
  const copyPatch = async () => {
    try {
      const result = (await pal.commands.execute("pal.git.review.patch", {
        scope: data?.scope,
        path: file?.path,
        ...(data?.runId ? { runId: data.runId } : {}),
      })) as { patch: string };
      if (!active.current) return;
      const patch = result.patch;
      if (!patch) throw Error("No patch available");
      let marker = "PAL_PATCH";
      while (patch.includes(marker)) marker += "_";
      await pal.commands.execute("clipboard.write", {
        text: `git apply <<'${marker}'\n${patch}\n${marker}`,
      });
      notify(t("已复制补丁命令", "Patch command copied"), "success");
    } catch (cause) {
      notify(String(cause), "error");
    }
  };
  const unavailable = (reason: string) =>
    ({
      binary: t(
        "二进制文件已变更，无法显示文本差异。",
        "Binary file changed; text diff is unavailable.",
      ),
      large: t(
        "文件较大，未保存文本差异。",
        "Large file; text diff was not stored.",
      ),
      symlink: t("符号链接已变更。", "Symbolic link changed."),
      encoding: t("此文件不是 UTF-8 文本。", "This file is not UTF-8 text."),
      budget: t(
        "文件内容超出本轮预览预算。",
        "File exceeds the turn preview budget.",
      ),
      complex: t(
        "差异较复杂，未计算精确行数。",
        "Complex diff; exact line counts unavailable.",
      ),
    })[reason] ?? t("此文件无法显示文本差异。", "Text diff unavailable.");
  return (
    <ReviewTheme.Provider value={snapshot?.theme?.mode ?? "light"}>
      <div
        ref={root}
        className={`mu-scope review-app${showTree ? " with-tree" : ""}${data?.overview ? " review-overview" : " review-single"}`}
        data-theme={snapshot?.theme?.mode ?? "light"}
        style={
          {
            "--review-navigation-width": `${effectiveNavigationWidth}px`,
          } as React.CSSProperties
        }
      >
        <header className="review-toolbar">
          <div className="review-heading">
            {data?.git ? (
              <ReviewScopeMenu
                git={data.git}
                scope={data.scope}
                label={scopeLabel}
                onSelect={scope}
                t={t}
              />
            ) : (
              <strong>
                {data?.mode === "turn"
                  ? t("本轮变更", "Turn changes")
                  : t("工作区变更", "Working tree changes")}
              </strong>
            )}
            <span className="review-total">
              <span className="added">+{data?.added ?? 0}</span>
              <span className="removed">−{data?.removed ?? 0}</span>
            </span>
          </div>
          <div
            className="review-tools"
            role="group"
            aria-label={t("审查操作", "Changes controls")}
          >
            <ReviewOptionsMenu
              words={words}
              whitespace={whitespace}
              toggleWords={() => setWords(!words)}
              toggleWhitespace={() => setWhitespace(!whitespace)}
              copy={() => void copyPatch()}
              showCopy={!!data?.git}
              canCopy={!!file && !file.unavailable && !busy}
              allCollapsed={displayed.every((item) => closed[item.path])}
              collapse={
                data?.overview
                  ? () => {
                      const collapse = !displayed.every(
                        (item) => closed[item.path],
                      );
                      setClosed(
                        Object.fromEntries(
                          displayed.map((item) => [item.path, collapse]),
                        ),
                      );
                    }
                  : undefined
              }
              t={t}
            />
            {files.length > 1 && (
              <ReviewButton
                title={t("定位文件", "Find file")}
                onClick={() => {
                  setTree(true);
                  requestAnimationFrame(() =>
                    root.current
                      ?.querySelector<HTMLInputElement>(".review-files input")
                      ?.focus(),
                  );
                }}
              >
                <Search />
              </ReviewButton>
            )}
            <ReviewButton
              title={t("加载完整文件", "Load full files")}
              aria-pressed={full}
              onClick={() => setFull(!full)}
            >
              <FileText />
            </ReviewButton>
            <span className="review-tool-divider" aria-hidden="true" />
            <ReviewButton
              className="review-mode-button"
              aria-label={t("对比模式", "Diff mode")}
              data-mode={mode ?? "auto"}
              title={`${t("对比模式", "Diff mode")}: ${mode === undefined ? t("自动", "Auto") : mode === "split" ? t("并排", "Split") : t("统一", "Unified")}`}
              onClick={() =>
                setMode(
                  mode === undefined
                    ? "unified"
                    : mode === "unified"
                      ? "split"
                      : undefined,
                )
              }
            >
              {mode === undefined ? (
                <AutoDiff />
              ) : mode === "split" ? (
                <Columns2 />
              ) : (
                <Rows />
              )}
            </ReviewButton>
            <ReviewButton
              title={t("渲染预览", "Rendered preview")}
              disabled={
                !displayed.some(
                  (item) =>
                    supportsPreview(item.path) &&
                    (!item.unavailable || item.unavailable === "complex"),
                )
              }
              aria-pressed={preview}
              onClick={() => setPreview(!preview)}
            >
              <Image />
            </ReviewButton>
            {files.length > 1 && (
              <ReviewButton
                title={t("文件导航", "File navigation")}
                aria-pressed={showTree}
                onClick={() => setTree(!showTree)}
              >
                <FolderTree weight={showTree ? "fill" : "regular"} />
              </ReviewButton>
            )}
            {data?.mode === "workspace" && (
              <ReviewButton
                disabled={busy}
                title={t("刷新", "Refresh")}
                onClick={() => void act("refresh")}
              >
                <RefreshCw className={busy ? "spin" : ""} />
              </ReviewButton>
            )}
          </div>
        </header>
        {data?.git && data.scope?.kind === "branch" && (
          <div className="review-branch-row">
            <span>{data.git.currentBranch}</span>
            <span>→</span>
            <ReviewBranchMenu
              git={data.git}
              scope={data.scope}
              onSelect={scope}
              t={t}
            />
          </div>
        )}
        {!!files.length && !data?.overview && (
          <p className="review-notice">
            {t(
              "此差异较大，每次仅显示一个文件",
              "This diff is large; showing one file at a time",
            )}
          </p>
        )}
        {data?.error && (
          <p role="alert" className="review-notice">
            {data.error}
          </p>
        )}
        {data?.incomplete && (
          <p className="review-notice">
            {t(
              "本轮文件较多，部分内容未保存；统计仅包含已记录的文件。",
              "Some changes were not recorded; totals cover recorded files only.",
            )}
          </p>
        )}
        <div className="review-layout">
          <main className="review-main" aria-busy={busy}>
            {!snapshot ? (
              <p className="review-empty">
                {t("正在加载变更…", "Loading changes…")}
              </p>
            ) : !files.length ? (
              <div className="review-empty">
                <FileDiff />
                <p>
                  {data?.scope?.kind === "branch" && !data.scope.ref
                    ? t(
                        "选择目标分支以查看变更",
                        "Choose a target branch to view changes",
                      )
                    : t("没有文件变更", "No changed files")}
                </p>
              </div>
            ) : (
              displayed.map((file) => (
                <section
                  key={file.path}
                  className="review-section"
                  data-file={file.path}
                >
                  <header
                    className={`review-file-heading${data?.overview ? " collapsible" : ""}`}
                    onClick={(event) => {
                      if (
                        !data?.overview ||
                        (event.target as Element).closest("button")
                      )
                        return;
                      setClosed((previous) => ({
                        ...previous,
                        [file.path]: !previous[file.path],
                      }));
                    }}
                  >
                    <FileTypeIcon path={file.path} />
                    <span>
                      <span className="review-path-directory">
                        {file.path.includes("/")
                          ? file.path.slice(0, file.path.lastIndexOf("/") + 1)
                          : ""}
                      </span>
                      {file.path.split("/").at(-1)}
                    </span>
                    {data?.overview && (
                      <ReviewButton
                        className="review-file-collapse"
                        title={t("展开 / 收起", "Expand / collapse")}
                        aria-expanded={!closed[file.path]}
                        onClick={() =>
                          setClosed((previous) => ({
                            ...previous,
                            [file.path]: !previous[file.path],
                          }))
                        }
                      >
                        <ChevronDown
                          style={{
                            transform: closed[file.path]
                              ? "rotate(-90deg)"
                              : undefined,
                          }}
                        />
                      </ReviewButton>
                    )}
                    <span className="review-total">
                      <span className="added">+{file.added}</span>
                      <span className="removed">−{file.removed}</span>
                    </span>
                    {file.status !== "deleted" && canOpenFile && (
                      <ReviewButton
                        title={t("打开文件", "Open file")}
                        onClick={() => {
                          void pal.commands
                            .execute("files.open", { path: file.path })
                            .catch(() =>
                              notify(
                                t(
                                  "无法打开文件，请检查文件查看器是否可用。",
                                  "Could not open file. Check that a file viewer is available.",
                                ),
                                "error",
                              ),
                            );
                        }}
                      >
                        <SquareArrowOutUpRight />
                      </ReviewButton>
                    )}
                  </header>
                  {!closed[file.path] && (
                    <>
                      {file.beforeImage || file.afterImage ? (
                        <div
                          className={`review-image-preview${fileSplit(file) ? " split" : ""}`}
                        >
                          {(fileSplit(file) || file.status === "deleted") && (
                            <div>
                              {file.beforeImage ? (
                                <img
                                  src={file.beforeImage}
                                  alt={t("修改前", "Before")}
                                />
                              ) : (
                                <span>{t("无图片", "No image")}</span>
                              )}
                            </div>
                          )}
                          {(fileSplit(file) || file.status !== "deleted") && (
                            <div>
                              {file.afterImage ? (
                                <img
                                  src={file.afterImage}
                                  alt={t("修改后", "After")}
                                />
                              ) : (
                                <span>{t("无图片", "No image")}</span>
                              )}
                            </div>
                          )}
                        </div>
                      ) : file.unavailable && file.unavailable !== "complex" ? (
                        <p className="review-empty">
                          {unavailable(file.unavailable)}
                        </p>
                      ) : preview && supportsPreview(file.path) ? (
                        <RenderedPreview
                          file={file}
                          split={fileSplit(file)}
                          zh={zh}
                        />
                      ) : (
                        <Diff
                          file={file}
                          split={fileSplit(file)}
                          dark={snapshot.theme?.mode === "dark"}
                          words={words}
                          full={full}
                          whitespace={whitespace}
                        />
                      )}
                    </>
                  )}
                </section>
              ))
            )}
            {files.length > 1 && !data?.overview && (
              <footer className="review-pagination">
                <button
                  disabled={busy || index <= 0}
                  onClick={() => void act("file", files[index - 1]!.path)}
                >
                  <ChevronLeft />
                  {t("上一个文件", "Previous file")}
                </button>
                <span>
                  {index + 1} / {files.length}
                </span>
                <button
                  disabled={busy || index >= files.length - 1}
                  onClick={() => void act("file", files[index + 1]!.path)}
                >
                  {t("下一个文件", "Next file")}
                  <ChevronRight />
                </button>
              </footer>
            )}
          </main>
          {showTree && (
            <aside className="review-files">
              <NavigationResize
                width={effectiveNavigationWidth}
                maxWidth={() => (root.current?.clientWidth ?? 800) * 0.5}
                onResize={setNavigationWidth}
                label={t("调整文件导航宽度", "Resize file navigation")}
              />
              <label className="review-search">
                <Search />
                <input
                  aria-label={t("筛选变更文件", "Filter changed files")}
                  placeholder={t("筛选文件…", "Filter files…")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <FileNavigationTree
                items={files.filter((item) =>
                  item.path.toLowerCase().includes(query.toLowerCase()),
                )}
                selected={file?.path}
                label={t("变更文件", "Changed files")}
                onSelect={(path) => {
                  if (!busy) void act("file", path);
                }}
              />
            </aside>
          )}
        </div>
      </div>
    </ReviewTheme.Provider>
  );
}
