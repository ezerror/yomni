"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { sliceToolOutputPage, type ToolOutputPage } from "@yomni/contracts";
import { Check, Copy } from "./icons.js";
import { useLabel } from "./provider.js";
import { CapsuleButton } from "./capsule-toolbar.js";
import { useDisclosureVisibility } from "./agent-disclosure.js";
import { Button } from "./primitives.js";

const consoleFollowSlack = 8;
const consolePreviewThreshold = 64 * 1024;
const consolePreviewLength = 4096;
const consoleInlineLimit = 512 * 1024;

function consoleOutputPreview(output: string): string {
  const lineEnd = output.lastIndexOf("\n", consolePreviewLength - 1);
  if (lineEnd !== -1) return output.slice(0, lineEnd + 1);
  // A single long line still needs a bounded preview.
  return output.slice(0, consolePreviewLength).replace(/[\uD800-\uDBFF\r]$/, "");
}

function ConsoleText({
  kind, value, copyLabel, children,
}: {
  kind: "command" | "output";
  value: string;
  copyLabel?: string;
  children: ReactNode;
}) {
  const t = useLabel();
  const [feedback, setFeedback] = useState<{ copied: boolean }>();
  useEffect(() => {
    if (!feedback?.copied) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 1400);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback({ copied: true });
    } catch {
      setFeedback({ copied: false });
    }
  }

  const label = copyLabel ?? (kind === "command" ? t("复制命令", "Copy command") : t("复制输出", "Copy output"));
  return (
    <section className="yomni-agent-console-text" data-console-text={kind}>
      {children}
      <CapsuleButton className="yomni-agent-console-copy" title={label} onClick={() => void copy()}>
        {feedback?.copied ? <Check size={14} /> : <Copy size={14} />}
      </CapsuleButton>
      {feedback?.copied && <span className="yomni-visually-hidden" role="status">{t("已复制", "Copied")}</span>}
      {feedback?.copied === false && <small role="status">{t("复制失败，请手动选择文本复制。", "Copy failed. Select the text to copy manually.")}</small>}
    </section>
  );
}

export function AgentConsoleResult({
  command, output, status, cwd, description, notice, followOutput = false, readOutput,
}: {
  command?: string | undefined;
  output?: string | undefined;
  status?: string;
  cwd?: string | undefined;
  description?: string;
  notice?: ReactNode;
  /** Start following new output until the reader moves away from the bottom. */
  followOutput?: boolean;
  readOutput?: ((offset: number, signal: AbortSignal) => Promise<ToolOutputPage | null>) | undefined;
}) {
  const label = useLabel();
  const visible = useDisclosureVisibility();
  const [fullOutput, setFullOutput] = useState(followOutput);
  const [page, setPage] = useState<{ value: ToolOutputPage; offsets: number[] }>();
  const [pageStatus, setPageStatus] = useState<"loading" | "unavailable">();
  const pageRequest = useRef<AbortController | undefined>(undefined);
  const log = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  const wasLive = useRef(false);
  const savedScrollTop = useRef(0);
  const restoreScrollTop = useRef(false);
  const focusOutput = useRef(false);
  const hasOutput = !!output;
  const paged = !followOutput && (!!readOutput || (output?.length ?? 0) > consoleInlineLimit);
  const shownPage = paged ? page : undefined;
  const preview = visible && !followOutput &&
    (paged ? !shownPage : !fullOutput && (output?.length ?? 0) > consolePreviewThreshold);
  const displayedOutput = visible && (output || shownPage)
    ? shownPage?.value.text ?? (preview ? consoleOutputPreview(output ?? "") :
        followOutput && output && output.length > consoleInlineLimit
          ? output.slice(-consoleInlineLimit).replace(/^[\uDC00-\uDFFF]/, "")
          : output)
    : undefined;
  const attachLog = useCallback((view: HTMLPreElement | null) => {
    if (log.current) savedScrollTop.current = log.current.scrollTop;
    log.current = view;
    restoreScrollTop.current = !!view;
  }, []);

  useLayoutEffect(() => {
    if (followOutput && !fullOutput) setFullOutput(true);
  }, [followOutput, fullOutput]);

  useEffect(() => {
    setPage(undefined);
    setPageStatus(undefined);
    return () => pageRequest.current?.abort();
  }, [readOutput, output, followOutput]);

  async function loadPage(offsets: number[], focus: boolean) {
    pageRequest.current?.abort();
    const controller = new AbortController();
    pageRequest.current = controller;
    setPageStatus("loading");
    try {
      const offset = offsets.at(-1) ?? 0;
      const value = readOutput
        ? await readOutput(offset, controller.signal)
        : sliceToolOutputPage(output ?? "", offset);
      if (controller.signal.aborted) return;
      if (!value) {
        setPageStatus("unavailable");
        return;
      }
      if (log.current) log.current.scrollTop = 0;
      savedScrollTop.current = 0;
      focusOutput.current = focus;
      setPage({ value, offsets });
      setPageStatus(undefined);
    } catch {
      if (!controller.signal.aborted) setPageStatus("unavailable");
    }
  }

  useLayoutEffect(() => {
    const view = log.current;
    if (!view) {
      if (!hasOutput) {
        savedScrollTop.current = 0;
        wasLive.current = followOutput;
      }
      return;
    }
    if (following.current && (followOutput || wasLive.current))
      view.scrollTop = view.scrollHeight;
    else if (restoreScrollTop.current)
      view.scrollTop = savedScrollTop.current;
    if (focusOutput.current) view.focus({ preventScroll: true });
    focusOutput.current = false;
    restoreScrollTop.current = false;
    wasLive.current = followOutput;
  }, [displayedOutput, hasOutput, followOutput, visible]);

  useLayoutEffect(() => {
    const view = log.current;
    if (!visible || !followOutput || !view || !hasOutput || typeof ResizeObserver === "undefined")
      return;
    const observer = new ResizeObserver(() => {
      if (following.current) view.scrollTop = view.scrollHeight;
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, [followOutput, hasOutput, visible]);

  return (
    <section className="yomni-agent-console">
      {cwd && <div>{cwd}</div>}
      {description && <div className="yomni-agent-console-description">{description}</div>}
      {command && (
        <ConsoleText kind="command" value={command}>
          <pre className="yomni-agent-console-command"><span>$ </span>{command}</pre>
        </ConsoleText>
      )}
      {notice}
      {displayedOutput && (
        <ConsoleText
          kind="output"
          value={paged ? displayedOutput : output ?? displayedOutput}
          {...(paged ? {
            copyLabel: shownPage
              ? label("复制本页输出", "Copy output page")
              : label("复制输出预览", "Copy output preview"),
          } : {})}
        >
          <pre
            ref={attachLog}
            onScroll={followOutput ? ({ currentTarget: view }) => {
              following.current =
                view.scrollHeight - view.scrollTop - view.clientHeight <= consoleFollowSlack;
            } : undefined}
            onWheel={followOutput ? ({ currentTarget: view, deltaY }) => {
              if (deltaY < 0 && view.scrollTop > 0) following.current = false;
            } : undefined}
            tabIndex={followOutput || shownPage || fullOutput ? 0 : undefined}
          >{displayedOutput}</pre>
        </ConsoleText>
      )}
      {preview && (
        <Button
          className="yomni-agent-console-expand"
          variant="quiet"
          size="sm"
          data-console-expand-output
          disabled={pageStatus === "loading"}
          onClick={({ currentTarget }) => {
            const focus = currentTarget.matches(":focus");
            if (paged) void loadPage([0], focus);
            else {
              focusOutput.current = focus;
              setFullOutput(true);
            }
          }}
        >
          {label("显示完整输出", "Show full output")}
        </Button>
      )}
      {visible && shownPage && (
        <div className="yomni-agent-console-pages">
          <Button
            variant="quiet"
            size="sm"
            disabled={shownPage.offsets.length < 2 || pageStatus === "loading"}
            onClick={() => void loadPage(shownPage.offsets.slice(0, -1), false)}
          >
            {label("上一页", "Previous page")}
          </Button>
          <small>{label(`第 ${shownPage.offsets.length} 页`, `Page ${shownPage.offsets.length}`)}</small>
          <Button
            variant="quiet"
            size="sm"
            disabled={shownPage.value.nextOffset === null || pageStatus === "loading"}
            onClick={() => {
              if (shownPage.value.nextOffset !== null)
                void loadPage([...shownPage.offsets, shownPage.value.nextOffset], false);
            }}
          >
            {label("下一页", "Next page")}
          </Button>
        </div>
      )}
      {visible && pageStatus === "unavailable" && (
        <small role="status">{label("无法读取此页，请重试。", "Could not read this page. Try again.")}</small>
      )}
      {status && <small role="status">{status}</small>}
    </section>
  );
}
