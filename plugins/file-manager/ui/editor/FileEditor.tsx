import React, {
  useMemo,
  useRef,
  useLayoutEffect,
  useCallback,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { File, Virtualizer, EditProvider } from "@pierre/diffs/react";
import {
  Editor,
  type EditorFactory,
  type EditorOptions,
} from "@pierre/diffs/edit";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { Button } from "@yomni/ui";
import { MessageCircle } from "@yomni/ui/icons";
import { pierreThemeStyles, pierreThemeVariables } from "@yomni/ui/files";
import { bundledLanguages } from "./shiki-runtime";
import type { FileSelection } from "./selection-draft";

type SelectionAction = Parameters<
  NonNullable<
    EditorOptions<"file", undefined, undefined>["renderSelectionAction"]
  >
>[0];
const editorStyles = `${pierreThemeStyles}
  .file-quote-button {
    display: inline-flex; align-items: center; gap: 5px; height: 24px;
    padding: 0 6px; border: 0; border-radius: 7px;
    background: transparent; color: var(--yomni-ink); cursor: pointer;
    font: 500 12px var(--yomni-font-ui, system-ui); white-space: nowrap;
  }
  .file-quote-button:hover { background: var(--yomni-soft); }
  .file-quote-button:focus { outline: none; }
  .file-quote-button:disabled { opacity: .65; cursor: default; }
`;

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
  quote,
}: {
  file: { path: string; version: string };
  location?: import("../state/file-tabs").FileLocation;
  value: string;
  onChange(value: string): void;
  dark: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  documentKey?: string | number;
  quote?: { label: string; add(selection: FileSelection): Promise<boolean> };
}) {
  const [quoteWidget, setQuoteWidget] = useState<{
    node: HTMLElement;
    action: SelectionAction;
  }>();
  const [quoting, setQuoting] = useState(false);
  const collapseSelection =
    useRef<(end: FileSelection["end"]) => void>(undefined);
  const quoteAvailable = Boolean(quote);
  const editorOptions = useMemo<EditorOptions<"file", undefined, undefined>>(
    () => ({
      enabledSelectionAction: quoteAvailable,
      renderSelectionAction(action) {
        const node = document.createElement("span");
        setQuoteWidget({ node, action });
        return node;
      },
    }),
    [quoteAvailable],
  );
  const addQuote = async () => {
    if (!quote || !quoteWidget?.node.isConnected || quoting) return;
    const { action } = quoteWidget;
    const selection = action.selection;
    setQuoting(true);
    try {
      if (await quote.add({ ...selection, text: action.getSelectionText() })) {
        if (quoteWidget.node.isConnected && action.selection === selection) {
          collapseSelection.current?.(selection.end);
          action.close();
        }
        setQuoteWidget((current) =>
          current === quoteWidget ? undefined : current,
        );
      }
    } finally {
      setQuoting(false);
    }
  };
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
            collapseSelection.current = (point) =>
              editor.setSelections([
                { start: point, end: point, direction: "none" },
              ]);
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
      unsafeCSS: editorStyles,
      onPostRender(element: HTMLElement) {
        node.current = element;
        reveal();
      },
    }),
    [dark, reveal],
  );
  return (
    <div
      className="file-editor-content"
      onKeyDownCapture={(event) => {
        if (
          !quoteWidget?.node.isConnected ||
          event.key !== "Enter" ||
          !event.shiftKey ||
          !(event.ctrlKey || event.metaKey) ||
          event.altKey ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void addQuote();
      }}
    >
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
            editorOptions={editorOptions}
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
        {quote &&
          quoteWidget &&
          createPortal(
            <Button
              className="file-quote-button"
              variant="ghost"
              size="small"
              disabled={quoting}
              aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => void addQuote()}
            >
              <MessageCircle size={13} aria-hidden />
              {quote.label}
            </Button>,
            quoteWidget.node,
          )}
      </EditProvider>
    </div>
  );
});
