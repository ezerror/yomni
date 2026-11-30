import React, { useEffect, useRef, type ReactNode, useState } from "react";
import { Button, PopoverMorph } from "@yomni/ui";
import { MessageCircle } from "@yomni/ui/icons";
import {
  fileQuoteShortcutLabel,
  isFileQuoteShortcut,
  type FileSelection,
} from "./editor/selection-draft";

export function previewTextRange(container: HTMLElement, selection: Selection) {
  if (selection.rangeCount !== 1) return;
  const shadowRoots: ShadowRoot[] = [];
  for (
    let root = container.getRootNode();
    root instanceof ShadowRoot;
    root = root.host.getRootNode()
  )
    shadowRoots.push(root);
  // The document selection may appear collapsed when retargeted to a panel host.
  const selected =
    selection.getComposedRanges?.({ shadowRoots })[0] ??
    selection.getRangeAt(0);
  if (
    selected.collapsed ||
    !container.contains(selected.startContainer) ||
    !container.contains(selected.endContainer)
  )
    return;
  const range = container.ownerDocument.createRange();
  range.setStart(selected.startContainer, selected.startOffset);
  range.setEnd(selected.endContainer, selected.endOffset);
  return range;
}

export function SelectableTextPreview({
  as: Element,
  className,
  source,
  firstLine,
  zh,
  label,
  onQuote,
  selectAllText = false,
  projectSelection,
  children,
}: {
  as: "pre" | "article";
  className?: string;
  source: string;
  firstLine?: number;
  zh: boolean;
  label?: string;
  onQuote?: (selection: FileSelection) => Promise<boolean>;
  selectAllText?: boolean;
  projectSelection(
    source: string,
    range: Range,
    container: HTMLElement,
  ): FileSelection | undefined;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [pending, setPending] = useState<{
    source: string;
    selection: FileSelection;
    range: Range;
    x: number;
    y: number;
    align: "start" | "end";
    below: boolean;
  }>();
  const [quoting, setQuoting] = useState(false);
  const preview = useRef<HTMLElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const frame = useRef(0);
  const canQuote = Boolean(onQuote);
  const visible = canQuote && pending?.source === source ? pending : undefined;
  useEffect(() => {
    setPending(undefined);
    return () => cancelAnimationFrame(frame.current);
  }, [canQuote, source, firstLine]);
  const readSelection = (container: HTMLElement) => {
    if (!canQuote) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (!container.isConnected) return;
      const selection = container.ownerDocument.getSelection();
      const range = selection && previewTextRange(container, selection);
      const projected = range && projectSelection(source, range, container);
      const rect = range?.getClientRects();
      const end = rect?.[rect.length - 1];
      const viewport = container.getBoundingClientRect();
      const align =
        end && end.left < viewport.left + viewport.width / 2 ? "start" : "end";
      const below = Boolean(end && end.top - viewport.top < 44);
      setPending(
        projected && range && end
          ? {
              source,
              range,
              selection: projected,
              align,
              below,
              x:
                (align === "start" ? end.left : end.right) -
                viewport.left -
                container.clientLeft +
                container.scrollLeft,
              y:
                (below ? end.bottom : end.top) -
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
      selection && container && previewTextRange(container, selection);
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
    <Element
      ref={(element) => {
        preview.current = element;
      }}
      className={className}
      tabIndex={canQuote || Element === "pre" ? 0 : undefined}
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
        if (
          selectAllText &&
          event.target === event.currentTarget &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "a"
        ) {
          event.preventDefault();
          event.stopPropagation();
          const container = event.currentTarget;
          const selection = container.ownerDocument.getSelection();
          if (!text.current || !selection) return;
          const range = container.ownerDocument.createRange();
          range.selectNodeContents(text.current);
          selection.removeAllRanges();
          selection.addRange(range);
          readSelection(container);
          return;
        }
        if (!visible || !isFileQuoteShortcut(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void quoteSelection();
      }}
      onScroll={() => setPending(undefined)}
    >
      {selectAllText ? <span ref={text}>{children}</span> : children}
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
        align={visible?.align}
        placement={
          visible?.below
            ? undefined
            : visible?.align === "start"
              ? "above-start"
              : "above-end"
        }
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
          {label ?? (zh ? "引用到聊天" : "Quote in chat")}
        </Button>
      </PopoverMorph>
    </Element>
  );
}
