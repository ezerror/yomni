import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, PopoverMorph } from "@yomni/ui";
import { MarkdownView } from "@yomni/ui/markdown";
import { MessageCircle } from "@yomni/ui/icons";
import {
  markdownPreviewRange,
  markdownSourceSelection,
  markMarkdownSource,
} from "./editor/markdown-source-selection";
import {
  fileQuoteShortcutLabel,
  isFileQuoteShortcut,
  type FileSelection,
} from "./editor/selection-draft";

export function MarkdownFilePreview({
  source,
  zh,
  onOpenLink,
  onQuote,
}: {
  source: string;
  zh: boolean;
  onOpenLink(href: string): void;
  onQuote?: (selection: FileSelection) => Promise<boolean>;
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [pending, setPending] = useState<{
    source: string;
    selection: FileSelection;
    range: Range;
    x: number;
    y: number;
    align: "start" | "end";
  }>();
  const [quoting, setQuoting] = useState(false);
  const preview = useRef<HTMLElement>(null);
  const frame = useRef(0);
  const canQuote = Boolean(onQuote);
  const visible = canQuote && pending?.source === source ? pending : undefined;
  const markdown = useMemo(
    () => (
      <MarkdownView
        rehypePlugins={canQuote ? [[markMarkdownSource, source]] : undefined}
        components={{
          a: ({ href, children, ...props }) => (
            <a
              {...props}
              href={href}
              onAuxClick={(event) => {
                if (!href || href.startsWith("#")) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.button === 1) onOpenLink(href);
              }}
              onClick={(event) => {
                if (!href || href.startsWith("#")) return;
                event.preventDefault();
                event.stopPropagation();
                onOpenLink(href);
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {source}
      </MarkdownView>
    ),
    [canQuote, onOpenLink, source],
  );

  useEffect(() => {
    setPending(undefined);
    return () => cancelAnimationFrame(frame.current);
  }, [canQuote, source]);
  const readSelection = (container: HTMLElement) => {
    if (!canQuote) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (!container.isConnected) return;
      const selection = container.ownerDocument.getSelection();
      const range = selection && markdownPreviewRange(container, selection);
      const projected = range && markdownSourceSelection(source, range);
      const rect = range?.getClientRects();
      const end = rect?.[rect.length - 1];
      const viewport = container.getBoundingClientRect();
      const align =
        end && end.left < viewport.left + viewport.width / 2 ? "start" : "end";
      setPending(
        projected && range && end
          ? {
              source,
              range,
              selection: projected,
              align,
              x:
                (align === "start" ? end.left : end.right) -
                viewport.left -
                container.clientLeft +
                container.scrollLeft,
              y:
                end.top -
                viewport.top -
                container.clientTop +
                container.scrollTop,
            }
          : undefined,
      );
    });
  };
  const dismiss = (target: NonNullable<typeof pending>) => {
    const container = preview.current;
    const selection = container?.ownerDocument.getSelection();
    const current =
      selection && container && markdownPreviewRange(container, selection);
    if (
      current &&
      current.compareBoundaryPoints(Range.START_TO_START, target.range) === 0 &&
      current.compareBoundaryPoints(Range.END_TO_END, target.range) === 0
    )
      selection.removeAllRanges();
    setPending((existing) => (existing === target ? undefined : existing));
  };
  const quoteSelection = async () => {
    if (!visible || !onQuote || quoting) return;
    setQuoting(true);
    try {
      if (await onQuote(visible.selection)) dismiss(visible);
    } finally {
      setQuoting(false);
    }
  };
  return (
    <article
      ref={preview}
      className="markdown file-markdown-preview"
      tabIndex={canQuote ? 0 : undefined}
      onMouseUp={(event) => {
        if (event.button === 0) readSelection(event.currentTarget);
      }}
      onKeyUp={(event) => {
        if (
          event.key.startsWith("Arrow") ||
          event.key === "Home" ||
          event.key === "End"
        )
          readSelection(event.currentTarget);
      }}
      onKeyDownCapture={(event) => {
        if (!visible || !isFileQuoteShortcut(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void quoteSelection();
      }}
      onScroll={() => setPending(undefined)}
    >
      {markdown}
      <span
        aria-hidden
        ref={setAnchor}
        className="file-preview-quote-anchor"
        style={{ left: visible?.x, top: visible?.y }}
      />
      <PopoverMorph
        open={Boolean(visible && anchor)}
        onOpenChange={(open) => {
          if (!open && visible) dismiss(visible);
        }}
        anchor={anchor}
        placement={visible?.align === "start" ? "above-start" : "above-end"}
        repositionKey={visible}
        className="file-preview-quote"
      >
        <Button
          variant="ghost"
          size="small"
          aria-keyshortcuts={fileQuoteShortcutLabel}
          disabled={quoting}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => void quoteSelection()}
        >
          <MessageCircle size={14} aria-hidden />
          {zh ? "引用源文到聊天" : "Quote source in chat"}
        </Button>
      </PopoverMorph>
    </article>
  );
}
