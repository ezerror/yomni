import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { messagePlainText } from "./message-plain-text";
import { downloadMessage } from "./message-export";
import { DeleteMessageTurn, type MessageDeletionContext } from "./DeleteMessageTurn";
import { memo, useEffect, useRef, useState } from "react";
import { Brain, Check, ChevronDown, Copy, Timer } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "@modera/contracts";
import { formatTokens } from "./RunStatistics";
import { PreviewLink } from "../panels/PreviewLink";

export interface MessageBookmarks {
  readonly ids: readonly string[];
  readonly set: (messageId: string, bookmarked: boolean) => Promise<void>;
}

export const MessageView = memo(function MessageView({
  message,
  live = false,
  intermediate = false,
  onQuote,
  bookmarks,
  deletion,
}: {
  readonly message: ChatMessage;
  readonly live?: boolean;
  readonly intermediate?: boolean;
  readonly bookmarks?: MessageBookmarks | undefined;
  readonly deletion?: MessageDeletionContext | undefined;
  readonly onQuote?: ((message: ChatMessage, mode?: "quote" | "restore" | "branch" | "edit" | "regenerate") => void | Promise<void>) | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const thinkingActive = live && !message.content;
  const [expanded, setExpanded] = useState(thinkingActive);
  const manuallyToggled = useRef(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const contentElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!manuallyToggled.current) setExpanded(thinkingActive);
  }, [thinkingActive]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (plain = false): Promise<void> => {
    try {
      await navigator.clipboard.writeText(plain && message.role === "assistant" && contentElement.current ? messagePlainText(contentElement.current) : message.content);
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
      data-message-id={message.id}
      tabIndex={-1}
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
          ref={contentElement}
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
        (message.content || !!message.attachments?.length) &&
        !message.toolCalls?.length && (
          <div className="message-actions">
            {deletion && <DeleteMessageTurn key={deletion.sessionId + message.id} messageId={message.id} context={deletion} />}
            <button
              type="button"
              title={t("conversation.copyMarkdown")}
              disabled={!message.content}
              aria-label={t("conversation.copyMarkdown")}
              onClick={() => void copy()}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
            <button type="button" disabled={!message.content} aria-label={t("conversation.copyPlain")} onClick={() => void copy(true)}>{t("conversation.copyPlain")}</button>
            <button type="button" onClick={() => { try { downloadMessage(message); } catch (cause) { setEditError(String(cause)); } }}>{t("conversation.exportMarkdown")}</button>
            {bookmarks && <button type="button" disabled={editBusy} aria-pressed={bookmarks.ids.includes(message.id)} onClick={() => {
              setEditBusy(true); setEditError("");
              void bookmarks.set(message.id, !bookmarks.ids.includes(message.id)).catch(cause => setEditError(String(cause))).finally(() => setEditBusy(false));
            }}>{t(bookmarks.ids.includes(message.id) ? "conversation.removeBookmark" : "conversation.addBookmark")}</button>}
            {!live && onQuote && <button type="button" disabled={!message.content} aria-label={t("conversation.quote")} onClick={() => onQuote(message)}>{t("conversation.quote")}</button>}
            {!live && onQuote && <button type="button" aria-label={t("conversation.restoreInput")} onClick={() => onQuote(message, "restore")}>{t("conversation.restoreInput")}</button>}
            {!live && onQuote && <button type="button" aria-label={t("conversation.branch")} onClick={() => void Promise.resolve(onQuote(message, "branch")).catch(cause => setEditError(String(cause)))}>{t("conversation.branch")}</button>}
            {message.role === "user" && onQuote && <button type="button" disabled={editBusy} onClick={() => { setEditText(message.content); setEditing(true); setEditError(""); }}>{t("conversation.editResend")}</button>}
            {message.role === "assistant" && onQuote && <button type="button" disabled={editBusy} onClick={() => {
              setEditBusy(true); setEditError("");
              void Promise.resolve(onQuote(message, "regenerate")).catch(cause => setEditError(String(cause))).finally(() => setEditBusy(false));
            }}>{t("conversation.regenerate")}</button>}
            {copyError && (
              <span role="status">{t("conversation.copyFailed")}</span>
            )}
          </div>
        )}
      {editing && <div className="message-edit">
        <p>{t("conversation.editBranchHint")}</p>
        <textarea aria-label={t("conversation.editResend")} value={editText} maxLength={100000} disabled={editBusy} onChange={event => setEditText(event.target.value)} />
        <button disabled={editBusy || (!editText.trim() && !message.attachments?.length)} onClick={() => {
          setEditBusy(true);
          void Promise.resolve(onQuote?.({ ...message, content: editText }, "edit")).then(() => setEditing(false)).catch(cause => setEditError(String(cause))).finally(() => setEditBusy(false));
        }}>{t("conversation.confirmEditResend")}</button>
        <button disabled={editBusy} onClick={() => setEditing(false)}>{t("queue.cancel")}</button>
      </div>}
      {editError && <p role="alert">{editError}</p>}
      {message.outcome && message.outcome !== "completed" && (
        <p className="message-outcome">
          {t(`conversation.${message.outcome}`)}
        </p>
      )}
    </article>
  );
});
