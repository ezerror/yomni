import React, {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button, Tooltip } from "@yomni/ui";
import { ChevronLeft, ChevronRight, Copy } from "@yomni/ui/icons";
import type { FileData, FileLocation } from "./state/file-tabs";
import { SelectableTextPreview } from "./SelectableTextPreview";
import { fileSelectionForOffsets } from "./editor/markdown-source-selection";
import type { FileSelection } from "./editor/selection-draft";
import { readPagedText, type PagedTextRead } from "./state/read-paged-text";

type Cursor = { offset: number; line: number; fromJump?: boolean };

const lineOffset = (source: string, relativeLine: number) => {
  let offset = 0;
  for (let i = 0; i < relativeLine; i++) {
    const newline = source.indexOf("\n", offset);
    if (newline < 0) return source.length;
    offset = newline + 1;
  }
  return offset;
};

export function PagedTextPreview({
  file,
  location,
  visible = true,
  locale = "zh-CN",
  onQuote,
  copyText,
  onCopyError,
  load,
}: {
  file: FileData;
  location?: FileLocation;
  visible?: boolean;
  locale?: string;
  onQuote?: (selection: FileSelection) => Promise<boolean>;
  copyText?: (text: string) => Promise<void>;
  onCopyError(error: unknown): void;
  load(request: PagedTextRead): Promise<FileData>;
}) {
  const zh = locale.startsWith("zh");
  const [page, setPage] = useState(file);
  const [firstLine, setFirstLine] = useState(file.textPage?.startLine ?? 1);
  const [history, setHistory] = useState<Cursor[]>([]);
  const [highlight, setHighlight] = useState<FileLocation>();
  const [pending, setPending] = useState<{ line?: number }>();
  const [error, setError] = useState(false);
  const [copying, setCopying] = useState(false);
  const copyingRequest = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const seen = useRef<FileLocation | undefined>(undefined);
  const row = useRef<HTMLElement>(null);
  const metadata = page.textPage!;
  const previous = history.at(-1);
  const previousLabel = previous?.fromJump
    ? zh
      ? "返回上一个位置"
      : "Back to previous location"
    : zh
      ? "上一页"
      : "Previous page";
  const nextLabel = zh ? "下一页" : "Next page";
  const copyLabel = zh ? "复制整个文件" : "Copy entire file";
  const size = `${(file.size / (1024 * 1024)).toFixed(1)} MiB`;

  const canCopy = visible && Boolean(copyText);
  useLayoutEffect(() => {
    if (!canCopy) setCopying(false);
    return () => {
      copyingRequest.current?.abort();
      copyingRequest.current = null;
    };
  }, [canCopy]);

  const copyFile = async () => {
    if (!canCopy || !copyText || copyingRequest.current) return;
    const request = new AbortController();
    copyingRequest.current = request;
    setCopying(true);
    try {
      const text = await readPagedText(page, load, request.signal);
      request.signal.throwIfAborted();
      await copyText(text);
    } catch (error) {
      if (!request.signal.aborted) onCopyError(error);
    } finally {
      if (copyingRequest.current === request) {
        copyingRequest.current = null;
        setCopying(false);
      }
    }
  };

  useEffect(
    () => () => {
      ++sequence.current;
    },
    [],
  );
  const navigate = async (
    target: Cursor | FileLocation,
    mode: "previous" | "next" | "jump",
  ) => {
    const request = ++sequence.current;
    const line = mode === "jump" ? target.line : undefined;
    setPending({ line });
    setError(false);
    try {
      const read =
        "offset" in target ? { offset: target.offset } : { line: target.line! };
      const next = await load({
        ...read,
        version: page.version,
        identity: metadata.identity,
      });
      if (sequence.current !== request) return;
      if (!next.textPage || next.version !== page.version)
        throw new Error("File changed");
      const start = next.textPage.startLine ?? target.line!;
      setPage(next);
      setFirstLine(start);
      if (next.textPage.offset !== metadata.offset) {
        setHistory((items) =>
          mode === "previous"
            ? items.slice(0, -1)
            : [
                ...items,
                {
                  offset: metadata.offset,
                  line: firstLine,
                  fromJump: mode === "jump",
                },
              ],
        );
      }
      setHighlight(mode === "jump" ? { ...target, line: start } : undefined);
    } catch {
      if (sequence.current === request) setError(true);
    } finally {
      if (sequence.current === request) setPending(undefined);
    }
  };
  const reveal = useEffectEvent((target: FileLocation) => {
    if (
      target.line === firstLine &&
      target.endLine === undefined &&
      metadata.offset === 0
    ) {
      setHighlight(target);
      return;
    }
    void navigate(target, "jump");
  });
  useEffect(() => {
    if (visible && location?.line && seen.current !== location) {
      seen.current = location;
      reveal(location);
    }
  }, [location, visible]);

  useLayoutEffect(() => {
    const mark = row.current;
    const container = mark?.closest("pre");
    if (mark && container)
      container.scrollTop +=
        mark.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        container.clientHeight / 3;
  }, [highlight, page]);

  const start = highlight?.line
    ? lineOffset(page.content, highlight.line - firstLine)
    : 0;
  const end = highlight?.line
    ? lineOffset(
        page.content,
        (highlight.endLine ?? highlight.line) - firstLine + 1,
      )
    : 0;
  const projectSelection = (
    source: string,
    range: Range,
    root: HTMLElement,
  ) => {
    const length = range.toString().length;
    const prefix = range.cloneRange();
    prefix.setStart(root, 0);
    const last = prefix.toString().length;
    return fileSelectionForOffsets(source, last - length, last, firstLine);
  };
  return (
    <section className="file-paged-text">
      <div className="file-preview-controls">
        <span>
          {zh
            ? `只读 · 第 ${firstLine} 行起 · ${size}`
            : `Read-only · From line ${firstLine} · ${size}`}
        </span>
        {copyText && (
          <Tooltip content={copyLabel}>
            <Button
              variant="ghost"
              size="small"
              disabled={!canCopy || copying}
              aria-label={copyLabel}
              onClick={() => void copyFile()}
            >
              <Copy size={14} aria-hidden />
            </Button>
          </Tooltip>
        )}
        <Tooltip content={previousLabel}>
          <Button
            variant="ghost"
            size="small"
            disabled={!!pending || !previous}
            aria-label={previousLabel}
            onClick={() => {
              if (previous) void navigate(previous, "previous");
            }}
          >
            <ChevronLeft size={14} aria-hidden />
          </Button>
        </Tooltip>
        <Tooltip content={nextLabel}>
          <Button
            variant="ghost"
            size="small"
            disabled={!!pending || metadata.eof}
            aria-label={nextLabel}
            onClick={() =>
              void navigate(
                {
                  offset: metadata.nextOffset,
                  line: firstLine + (page.content.match(/\n/g)?.length ?? 0),
                },
                "next",
              )
            }
          >
            <ChevronRight size={14} aria-hidden />
          </Button>
        </Tooltip>
      </div>
      {copying && (
        <p role="status">{zh ? "正在复制整个文件…" : "Copying entire file…"}</p>
      )}
      {pending && (
        <p role="status">
          {pending.line
            ? zh
              ? `正在定位第 ${pending.line} 行…`
              : `Finding line ${pending.line}…`
            : zh
              ? "正在读取…"
              : "Reading…"}
        </p>
      )}
      {error && (
        <p role="alert">
          {zh
            ? "无法读取该位置。文件可能已变化，请重新打开。"
            : "Could not open that location. Reopen the file if it has changed."}
        </p>
      )}
      <SelectableTextPreview
        as="pre"
        key={metadata.offset}
        source={page.content}
        firstLine={firstLine}
        zh={zh}
        selectAllText
        projectSelection={projectSelection}
        onQuote={visible && !pending ? onQuote : undefined}
      >
        {highlight?.line ? (
          <>
            {page.content.slice(0, start)}
            <mark ref={row} data-preview-line={highlight.line}>
              {page.content.slice(start, end)}
            </mark>
            {page.content.slice(end)}
          </>
        ) : (
          page.content
        )}
      </SelectableTextPreview>
    </section>
  );
}
