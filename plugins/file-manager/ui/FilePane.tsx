import React, { useCallback, useEffect, useRef } from "react";
import { HighlightScope } from "./HighlightPool";
import { FileEditor } from "./editor/FileEditor";
import type { FileSelection } from "./editor/selection-draft";
import { ConflictReview } from "./editor/ConflictReview";
import type { ConflictAction } from "./state/file-conflict";
import { MediaPreview } from "./MediaPreview";
import { MarkdownFilePreview } from "./MarkdownFilePreview";
import { PagedTextPreview } from "./PagedTextPreview";
import type { PagedTextRead } from "./state/read-paged-text";
import { HtmlPreview, NotebookPreview } from "./RichTextPreview";
import { OfficeEditor, type OfficeApi } from "./preview/OfficeEditor";
import type { DocumentReaders } from "./preview/document-readers";
import { DocumentPreview } from "./preview/DocumentPreview";
import type { FileData } from "./state/file-tabs";
import { updateTab, type FileTab, type TabsState } from "./state/file-tabs";
export const FilePane = React.memo(function FilePane({
  tab,
  officeApi,
  readers,
  officeBasePath,
  visible,
  dark,
  update,
  onOpenLink,
  loadPage,
  locale,
  busy,
  onResolveConflict,
  onError,
  onQuoteSelection,
  copyText,
}: {
  officeApi: OfficeApi;
  readers: DocumentReaders;
  officeBasePath?: string | undefined;
  locale: string;
  onError(error: unknown, action?: string): void;
  busy: boolean;
  onResolveConflict(path: string, action: ConflictAction): void;
  loadPage(path: string, request: PagedTextRead): Promise<FileData>;
  onOpenLink(path: string, href: string): void;
  tab: FileTab;
  visible: boolean;
  dark: boolean;
  update(change: (state: TabsState) => TabsState): void;
  onQuoteSelection?(path: string, selection: FileSelection): Promise<boolean>;
  copyText?: (text: string) => Promise<void>;
}) {
  const basicOffice = !tab.file.external && /\.(docx|xlsx|pptx)$/i.test(tab.file.path) &&
    tab.file.size <= 10 * 1024 * 1024;
  // Link and restore operations can open a rich preview directly. Once
  // visited, keep the editor attached for undo, selections and scroll.
  const opened = useRef(false);
  useEffect(() => {
    if (!tab.preview) opened.current = true;
  }, [tab.preview]);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(tab);
  latest.current = tab;
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!visible) return;
    const target = root.current?.querySelector<HTMLElement>(
      tab.preview ? ".markdown" : ".editor-host",
    );
    const position = tab.preview ? tab.scroll?.preview : tab.scroll?.edit;
    if (!target || !position) return;
    const frame = requestAnimationFrame(() => {
      target.scrollTop = position.top;
      target.scrollLeft = position.left;
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, tab.preview, tab.editorRevision]);
  useEffect(() => () => clearTimeout(scrollTimer.current), []);
  const onChange = useCallback(
    (content: string) =>
      update((s) => updateTab(s, tab.file.path, (t) => ({ ...t, content }))),
    [update, tab.file.path],
  );
  const openPreviewLink = useCallback(
    (href: string) => onOpenLink(tab.file.path, href),
    [onOpenLink, tab.file.path],
  );
  const quote =
    visible && !tab.file.external && onQuoteSelection
      ? (selection: FileSelection) => onQuoteSelection(tab.file.path, selection)
      : undefined;
  return (
    <div
      ref={root}
      onScrollCapture={(event) => {
        const element = event.target as HTMLElement;
        if (!element.matches?.(".markdown, .editor-host")) return;
        const key = latest.current.preview ? "preview" : "edit";
        const position = { top: element.scrollTop, left: element.scrollLeft };
        clearTimeout(scrollTimer.current);
        scrollTimer.current = setTimeout(
          () =>
            update((state) =>
              updateTab(state, tab.file.path, (item) => ({
                ...item,
                scroll: { ...item.scroll, [key]: position },
              })),
            ),
          100,
        );
      }}
      className="file-pane"
      inert={!visible}
      aria-hidden={!visible}
      style={{
        visibility: visible ? "visible" : "hidden",
        zIndex: visible ? 1 : 0,
      }}
      role="tabpanel"
      aria-label={tab.file.path}
    >
      {tab.conflict ? (
        <HighlightScope active>
          <ConflictReview
            tab={tab}
            dark={dark}
            locale={locale}
            busy={busy}
            visible={visible}
            onResolve={(action) => onResolveConflict(tab.file.path, action)}
          />
        </HighlightScope>
      ) : tab.file.previewKind === "image" ? (
        <figure className="file-image-preview">
          <img
            src={tab.file.source}
            alt={tab.file.path.split(/[\\/]/).at(-1)}
            onError={(event) => {
              event.currentTarget.alt =
                "无法预览此图片，请重新打开或使用外部应用。";
            }}
          />
        </figure>
      ) : tab.file.previewKind === "video" ||
        tab.file.previewKind === "audio" ? (
        <MediaPreview
          locale={locale}
          onError={onError}
          source={tab.file.source!}
          kind={tab.file.previewKind}
          visible={visible}
        />
      ) : tab.file.previewKind === "unsupported" ? (
        <div className="file-unsupported">
          <p>此格式暂不支持内置预览。</p>
          <p>请使用右上角“打开”选择外部应用。</p>
        </div>
      ) : tab.file.previewKind ? (
        basicOffice ? <OfficeEditor key={tab.file.path} file={tab.file}
            sourcePath={[officeBasePath, tab.file.path].filter(Boolean).join("/")} api={officeApi} visible={visible} locale={locale}
          onSaved={version=>update(state=>updateTab(state,tab.file.path,t=>({
            ...t,file:{...t.file,version,size:Number(version.split(":")[1])},
          })))}>
          <DocumentPreview readers={readers} kind={tab.file.previewKind} source={tab.file.source!} name={tab.file.path}
            visible={visible} dark={dark} />
        </OfficeEditor> : <DocumentPreview
          readers={readers}
          kind={tab.file.previewKind}
          source={tab.file.source!}
          name={tab.file.path}
          visible={visible}
          dark={dark}
        />
      ) : tab.file.textPage ? (
        <PagedTextPreview
          key={`${tab.file.version}:${tab.file.textPage.identity ?? ""}`}
          file={tab.file}
          location={tab.location}
          visible={visible}
          locale={locale}
          onQuote={quote}
          copyText={copyText}
          onCopyError={(error) => onError(error, "copy-file")}
          load={(request) => loadPage(tab.file.path, request)}
        />
      ) : (
        <>
          {(!tab.preview || opened.current) && (
            <HighlightScope active={!!(tab.file.external || tab.file.readOnly)}>
              <div className="file-editor-pane" hidden={tab.preview}>
                <FileEditor
                  key={tab.editorRevision ?? 0}
                  documentKey={tab.editorRevision ?? 0}
                  autoFocus={!!tab.editorRevision && visible}
                  location={tab.location}
                  file={tab.file}
                  value={tab.content}
                  onChange={onChange}
                  dark={dark}
                  readOnly={tab.file.external || tab.file.readOnly}
                  quote={
                    !tab.preview && quote
                      ? {
                          label: locale.startsWith("zh")
                            ? "引用到聊天"
                            : "Quote in chat",
                          add: quote,
                        }
                      : undefined
                  }
                />
              </div>
            </HighlightScope>
          )}
          {tab.preview && /\.html?$/i.test(tab.file.path) ? (
            <HtmlPreview content={tab.content} />
          ) : tab.preview && /\.ipynb$/i.test(tab.file.path) ? (
            <NotebookPreview content={tab.content} />
          ) : (
            tab.preview && (
              <MarkdownFilePreview
                source={tab.content}
                zh={locale.startsWith("zh")}
                onOpenLink={openPreviewLink}
                onQuote={quote}
              />
            )
          )}
        </>
      )}
    </div>
  );
});
