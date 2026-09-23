import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { memo, useEffect, useRef, useState } from "react";
import { Brain, Check, ChevronDown, Copy, Timer } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "@modera/contracts";
import { formatTokens } from "./RunStatistics";
import { PreviewLink } from "../panels/PreviewLink";

export const MessageView = memo(function MessageView({
  message,
  live = false,
  intermediate = false,
}: {
  readonly message: ChatMessage;
  readonly live?: boolean;
  readonly intermediate?: boolean;
}): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const thinkingActive = live && !message.content;
  const [expanded, setExpanded] = useState(thinkingActive);
  const manuallyToggled = useRef(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  useEffect(() => {
    if (!manuallyToggled.current) setExpanded(thinkingActive);
  }, [thinkingActive]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  };
  if (message.role === "tool")
    return (
      <details className="tool-message">
        <summary>{t("tools.result")}</summary>
        <pre>{message.content}</pre>
      </details>
    );
  return (
    <article
      className={`message-row ${message.role}${message.toolCalls?.length ? " tool-turn" : ""}`}
    >
      {!!message.attachments?.length && <div className="attachment-list">{message.attachments.map(file => <span className="attachment-chip" key={file.id}>📎 {file.name} · {Math.ceil(file.size / 1024)} KB</span>)}</div>}
      {message.thinking && (
        <section className="thinking-block">
          <button
            type="button"
            className="thinking-toggle"
            aria-expanded={expanded}
            onClick={() => {
              manuallyToggled.current = true;
              setExpanded(!expanded);
            }}
          >
            <Brain size={16} />
            <span>
              {thinkingActive
                ? t("conversation.thinking")
                : expanded
                  ? t("conversation.thinkingContent")
                  : i18n.language.startsWith("zh")
                    ? "思考完毕"
                    : "Thought"}
            </span>
            {(message.reasoning || message.metrics) && (
              <span className="thinking-meta">
                <Timer size={12} />
                {(
                  (message.reasoning?.durationMs ??
                    message.metrics!.thinkingDurationMs) / 1000
                ).toFixed(1)}
                s ·{" "}
                {(message.reasoning?.estimated ??
                message.metrics!.thinkingTokensEstimated)
                  ? "≈"
                  : ""}
                {formatTokens(
                  message.reasoning?.tokens ?? message.metrics!.thinkingTokens,
                )}{" "}
                tokens
              </span>
            )}
            <ChevronDown size={14} className={expanded ? "" : "collapsed"} />
          </button>
          {expanded && (
            <div className="thinking-content markdown" dir="auto">
              <Markdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: PreviewLink,
                  pre: MarkdownCode,
                  table: MarkdownTable,
                }}
              >
                {message.thinking}
              </Markdown>
            </div>
          )}
        </section>
      )}
      {message.content && (
        <div
          className={`message-content${message.role === "assistant" ? " markdown" : ""}`}
          dir="auto"
        >
          {message.role === "assistant" ? (
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: PreviewLink,
                pre: MarkdownCode,
                table: MarkdownTable,
              }}
            >
              {message.content}
            </Markdown>
          ) : (
            message.content
          )}
          {live && !message.toolCalls?.length && (
            <span className="stream-caret" />
          )}
        </div>
      )}
      {!live &&
        !intermediate &&
        message.content &&
        !message.toolCalls?.length && (
          <div className="message-actions">
            <button
              type="button"
              title={t("conversation.copy")}
              aria-label={t("conversation.copy")}
              onClick={() => void copy()}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
            {copyError && (
              <span role="status">{t("conversation.copyFailed")}</span>
            )}
          </div>
        )}
      {message.outcome && message.outcome !== "completed" && (
        <p className="message-outcome">
          {t(`conversation.${message.outcome}`)}
        </p>
      )}
    </article>
  );
});
