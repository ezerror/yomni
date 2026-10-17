import React, { useCallback } from "react";
import { FileEditor } from "./editor/FileEditor";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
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
  const onChange = useCallback(
    (content: string) =>
      update((s) => updateTab(s, tab.file.path, (t) => ({ ...t, content }))),
    [update, tab.file.path],
  );
  return (
    <div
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
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children, ...props }) => (
                    <a
                      {...props}
                      href={href}
                      onClick={(event) => {
                        if (
                          !href ||
                          href.startsWith("#") ||
                          /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)
                        )
                          return;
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
              </ReactMarkdown>
            </article>
          )}
        </>
      )}
    </div>
  );
});
