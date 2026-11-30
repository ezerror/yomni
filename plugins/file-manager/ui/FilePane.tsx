import React, { useCallback, useEffect, useRef } from "react";
import { FileEditor } from "./editor/FileEditor";
import type { FileSelection } from "./editor/selection-draft";
import { ConflictReview } from "./editor/ConflictReview";
import type { ConflictAction } from "./state/file-conflict";
import { MediaPreview } from "./MediaPreview";
import { PagedTextPreview } from "./PagedTextPreview";
import { HtmlPreview, NotebookPreview } from "./RichTextPreview";
import { DocumentPreview } from "./preview/DocumentPreview";
import type { FileData } from "./state/file-tabs";
import { MarkdownView } from "@yomni/ui/markdown";
import { updateTab, type FileTab, type TabsState } from "./state/file-tabs";
export const FilePane = React.memo(function FilePane({
  tab,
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
}: {
  locale: string;
  onError(error: unknown, action?: string): void;
  busy: boolean;
  onResolveConflict(path: string, action: ConflictAction): void;
  loadPage(path: string, offset: number, version: string): Promise<FileData>;
  onOpenLink(path: string, href: string): void;
  tab: FileTab;
  visible: boolean;
  dark: boolean;
  update(change: (state: TabsState) => TabsState): void;
  onQuoteSelection?(path: string, selection: FileSelection): Promise<boolean>;
}) {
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
        <ConflictReview
          tab={tab}
          dark={dark}
          locale={locale}
          busy={busy}
          visible={visible}
          onResolve={(action) => onResolveConflict(tab.file.path, action)}
        />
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
        <DocumentPreview
          kind={tab.file.previewKind}
          source={tab.file.source!}
          name={tab.file.path}
          visible={visible}
          dark={dark}
        />
      ) : tab.file.textPage ? (
        <PagedTextPreview
          key={tab.file.version}
          file={tab.file}
          load={(offset, version) => loadPage(tab.file.path, offset, version)}
        />
      ) : (
        <>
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
                visible && !tab.preview && onQuoteSelection
                  ? {
                      label: locale.startsWith("zh")
                        ? "引用到聊天"
                        : "Quote in chat",
                      add: (selection) =>
                        onQuoteSelection(tab.file.path, selection),
                    }
                  : undefined
              }
            />
          </div>
          {tab.preview && /\.html?$/i.test(tab.file.path) ? (
            <HtmlPreview content={tab.content} />
          ) : tab.preview && /\.ipynb$/i.test(tab.file.path) ? (
            <NotebookPreview content={tab.content} />
          ) : (
            tab.preview && (
              <article className="markdown">
                <MarkdownView
                  components={{
                    a: ({ href, children, ...props }) => (
                      <a
                        {...props}
                        href={href}
                        onAuxClick={(event) => {
                          if (!href || href.startsWith("#")) return;
                          event.preventDefault();
                          event.stopPropagation();
                          if (event.button === 1)
                            onOpenLink(tab.file.path, href);
                        }}
                        onClick={(event) => {
                          if (!href || href.startsWith("#")) return;
                          event.preventDefault();
                          event.stopPropagation();
                          onOpenLink(tab.file.path, href);
                        }}
                      >
                        {children}
                      </a>
                    ),
                  }}
                >
                  {tab.content}
                </MarkdownView>
              </article>
            )
          )}
        </>
      )}
    </div>
  );
});
