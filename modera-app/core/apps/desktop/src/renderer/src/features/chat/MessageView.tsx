import { ChatAttachments, ChatMessageSurface, AgentReasoning } from "@modera/ui";
import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { memo, useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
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
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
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
    <ChatMessageSurface
      role={message.role === "user" ? "user" : "assistant"}
      className={`message-row ${message.role}${message.toolCalls?.length ? " tool-turn" : ""}`}
    >
      <ChatAttachments items={message.attachments ?? []} />
      {message.thinking && <AgentReasoning
        title={thinkingActive ? t("conversation.thinking") : i18n.language.startsWith("zh") ? "思考完毕" : "Thought"}
        running={thinkingActive}
        {...(message.reasoning || message.metrics ? {
          duration: `${((message.reasoning?.durationMs ?? message.metrics?.thinkingDurationMs ?? 0) / 1000).toFixed(1)}s`,
          tokens: `${(message.reasoning?.estimated ?? message.metrics?.thinkingTokensEstimated) ? "≈" : ""}${formatTokens(message.reasoning?.tokens ?? message.metrics?.thinkingTokens ?? 0)} tokens`,
        } : {})}
        content={<div className="markdown" dir="auto"><Markdown remarkPlugins={[remarkGfm]} components={{ a: PreviewLink, pre: MarkdownCode, table: MarkdownTable }}>{message.thinking}</Markdown></div>}
      />}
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
    </ChatMessageSurface>
  );
});
