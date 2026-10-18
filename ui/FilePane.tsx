import React, { useCallback, useEffect, useRef } from "react";
import { FileEditor } from "./editor/FileEditor";
import { MarkdownView } from "@pal/ui/markdown";
import { updateTab, type FileTab, type TabsState } from "./state/file-tabs";
export const FilePane = React.memo(function FilePane({
  tab,
  visible,
  dark,
  update,
  onOpenLink,
}: {
  onOpenLink(path: string, href: string): void;
  tab: FileTab;
  visible: boolean;
  dark: boolean;
  update(change: (state: TabsState) => TabsState): void;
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
  }, [visible, tab.preview, tab.file.version]);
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
      {tab.file.imageSource ? (
        <figure className="file-image-preview">
          <img
            src={tab.file.imageSource}
            alt={tab.file.path.split(/[\\/]/).at(-1)}
          />
        </figure>
      ) : (
        <>
          <div className="file-editor-pane" hidden={tab.preview}>
            <FileEditor
              file={tab.file}
              value={tab.content}
              onChange={onChange}
              dark={dark}
            />
          </div>
          {tab.preview && (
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
                        if (event.button === 1) onOpenLink(tab.file.path, href);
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
          )}
        </>
      )}
    </div>
  );
});
