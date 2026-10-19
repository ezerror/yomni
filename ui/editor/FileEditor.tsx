import React, { useMemo, useRef } from "react";
import { File, Virtualizer, EditProvider } from "@pierre/diffs/react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { pierreThemeStyles, pierreThemeVariables } from "@pal/ui/files";
import { bundledLanguages } from "./shiki-runtime";

const languageAliases: Record<
  string,
  "c" | "bash" | "docker" | "markdown" | "html" | "css"
> = {
  cpp: "c",
  zsh: "bash",
  shellscript: "bash",
  dockerfile: "docker",
  mdx: "markdown",
  vue: "html",
  svelte: "html",
  xml: "html",
  scss: "css",
  less: "css",
};

/** Drafts stay in the plugin; saving and version checks remain command-owned. */
export const FileEditor = React.memo(function FileEditor({
  file,
  value,
  onChange,
  dark,
  readOnly = false,
  autoFocus = false,
  documentKey = file.version,
}: {
  file: { path: string; version: string };
  value: string;
  onChange(value: string): void;
  dark: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  documentKey?: string | number;
}) {
  const latest = useRef(onChange);
  latest.current = onChange;
  const focusPending = useRef(autoFocus);
  const createEditor = useMemo<EditorFactory<undefined, undefined>>(
    () => (type, options, key) =>
      new Editor(
        type,
        {
          ...options,
          onAttach(editor, instance) {
            options.onAttach?.(editor, instance);
            if (focusPending.current) {
              focusPending.current = false;
              editor.focus({ preventScroll: true });
            }
          },
        },
        key,
      ),
    [],
  );
  // Do not feed change events or save acknowledgements back into the live
  // document. Only an external reload/resolution changes its document key.
  const source = useMemo(() => {
    const detected = getFiletypeFromFileName(file.path);
    // Keep the shipped renderer within the host asset limit. C-family files
    // share the compact C grammar; unsupported grammars remain editable text.
    const language = languageAliases[detected] ?? detected;
    return {
      name: file.path,
      cacheKey: `${file.path}:${documentKey}:${file.version}`,
      contents: value,
      lang: Object.hasOwn(bundledLanguages, language)
        ? language
        : ("text" as const),
    };
  }, [file.path, documentKey]);
  const options = useMemo(
    () => ({
      theme: { light: "pierre-light", dark: "pierre-dark" },
      themeType: dark ? ("dark" as const) : ("light" as const),
      disableFileHeader: true,
      overflow: "wrap" as const,
      preferredHighlighter: "shiki-js" as const,
      // Bound individual minified/embedded lines without disabling the whole file.
      tokenizeMaxLineLength: 1000,
      unsafeCSS: pierreThemeStyles,
    }),
    [dark],
  );
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer className="editor-host">
        <File
          key={`${file.path}:${documentKey}`}
          file={source}
          options={options}
          edit={!readOnly}
          onEditChange={(event) => latest.current(event.file.contents)}
          onEditComplete={() => "reject"}
          style={
            {
              ...pierreThemeVariables,
              background: "var(--mu-page)",
              "--diffs-font-size": "13px",
              "--diffs-line-height": "22px",
            } as React.CSSProperties
          }
        />
      </Virtualizer>
    </EditProvider>
  );
});
