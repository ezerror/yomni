import React, { useMemo, useRef, useLayoutEffect, useCallback } from "react";
import { File, Virtualizer, EditProvider } from "@pierre/diffs/react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { pierreThemeStyles, pierreThemeVariables } from "@yomni/ui/files";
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
  location,
  value,
  onChange,
  dark,
  readOnly = false,
  autoFocus = false,
  documentKey = file.version,
}: {
  file: { path: string; version: string };
  location?: import("../state/file-tabs").FileLocation;
  value: string;
  onChange(value: string): void;
  dark: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  documentKey?: string | number;
}) {
  const selectLocation = useRef<(() => void) | undefined>(undefined);
  const navigation = useRef(location);
  navigation.current = location;
  const node = useRef<HTMLElement | null>(null);
  const frame = useRef(0);
  const handled = useRef<object | undefined>(undefined);
  const reveal = useCallback(() => {
    const target = navigation.current;
    if (!target?.line || handled.current === target) return;
    selectLocation.current?.();
    cancelAnimationFrame(frame.current);
    let attempts = 0;
    const scroll = () => {
      const host = node.current;
      const container = host?.closest<HTMLElement>(".editor-host");
      const shadow = host?.shadowRoot;
      if (!host || !container || !shadow) return;
      const line = Math.min(
        target.line!,
        Math.max(1, value.split("\n").length),
      );
      const row = shadow.querySelector<HTMLElement>(`[data-line="${line}"]`);
      if (row) {
        container.scrollTop +=
          row.getBoundingClientRect().top -
          container.getBoundingClientRect().top -
          container.clientHeight / 2 +
          row.getBoundingClientRect().height / 2;
        handled.current = target;
        return;
      }
      const rows = Array.from(
        shadow.querySelectorAll<HTMLElement>("[data-line]"),
      );
      const rowHeight = parseFloat(getComputedStyle(host).lineHeight) || 22;
      const nearest = rows.reduce<HTMLElement | undefined>(
        (best, row) =>
          !best ||
          Math.abs(Number(row.dataset.line) - line) <
            Math.abs(Number(best.dataset.line) - line)
            ? row
            : best,
        undefined,
      );
      container.scrollTop = Math.max(
        0,
        nearest
          ? container.scrollTop +
              nearest.getBoundingClientRect().top -
              container.getBoundingClientRect().top +
              (line - Number(nearest.dataset.line)) * rowHeight -
              container.clientHeight / 2
          : (line - 1) * rowHeight - container.clientHeight / 2,
      );
      if (++attempts < 20) frame.current = requestAnimationFrame(scroll);
    };
    frame.current = requestAnimationFrame(scroll);
  }, [value]);
  useLayoutEffect(() => {
    reveal();
    return () => cancelAnimationFrame(frame.current);
  }, [location?.navigationId, reveal]);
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
            selectLocation.current = () => {
              const target = navigation.current;
              if (!target?.line || !target.column) return;
              const lines = editor.getText().split("\n");
              const line = Math.min(target.line, lines.length) - 1;
              const endLine =
                Math.min(target.endLine ?? target.line, lines.length) - 1;
              editor.setSelections([
                {
                  start: {
                    line,
                    character: Math.min(target.column - 1, lines[line].length),
                  },
                  end: {
                    line: endLine,
                    character: Math.min(
                      (target.endColumn ?? target.column) - 1,
                      lines[endLine].length,
                    ),
                  },
                  direction: "forward",
                },
              ]);
            };
            selectLocation.current();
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
      onPostRender(element: HTMLElement) {
        node.current = element;
        reveal();
      },
    }),
    [dark, reveal],
  );
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer className="editor-host">
        <File
          key={`${file.path}:${documentKey}`}
          file={source}
          selectedLines={
            location?.line
              ? {
                  start: Math.min(location.line, value.split("\n").length),
                  end: Math.min(
                    location.endLine ?? location.line,
                    value.split("\n").length,
                  ),
                }
              : undefined
          }
          options={options}
          edit={!readOnly}
          onEditChange={(event) => latest.current(event.file.contents)}
          onEditComplete={() => "reject"}
          style={
            {
              ...pierreThemeVariables,
              background: "var(--yomni-page)",
            } as React.CSSProperties
          }
        />
      </Virtualizer>
    </EditProvider>
  );
});
