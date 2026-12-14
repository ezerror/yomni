import { useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { MessageMarkdown } from "./MessageMarkdown";
import { unified } from "unified";
import remarkParse from "remark-parse";
import type { Nodes } from "mdast";
import { Tooltip } from "@yomni/ui/tooltip";
import { ChatAttachments, ChatMessageSurface } from "@yomni/ui/chat";
import { AgentReasoning } from "@yomni/ui/agent-activity";
import { useLabel } from "@yomni/ui/provider";
import { AgentConsoleResult } from "@yomni/ui/agent-tool-results";
import { messagePlainText } from "./message-plain-text";
import { downloadMessage } from "./message-export";
import {
  DeleteMessageTurn,
  type MessageDeletionContext,
} from "./DeleteMessageTurn";
import { Children, memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Ellipsis,
  FileDown,
  GitBranch,
  Link,
  Pencil,
  Quote,
  RotateCcw,
  TextCursorInput,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { ChatMessage, SessionId } from "@yomni/contracts";
import { formatTokens } from "./RunStatistics";
import { AttachmentThumbnail, CodeReviewAnnotations, usePluginUi } from "@yomni/ui-runtime";
import { AttachmentImagePreview } from "@yomni/ui-runtime";
import { SubagentReport } from "./SubagentReport";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import { sentSkillParts } from "./sent-skill-content";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { MessageLinkContext } from "./message-link-context";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { conversationApi } from "../../app/conversation-api";

const previewMarkdown = unified().use(remarkParse);
const messageTimeFormats = new Map<string, {
  full: Intl.DateTimeFormat;
  short: Intl.DateTimeFormat;
}>();

function formatMessageTime(date: Date, locale: string) {
  let formats = messageTimeFormats.get(locale);
  if (!formats) {
    formats = {
      full: new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      }),
      short: new Intl.DateTimeFormat(locale, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    };
    messageTimeFormats.set(locale, formats);
  }
  return { title: formats.full.format(date), text: formats.short.format(date) };
}

function previewText(node: Nodes): string {
  if (node.type === "html" || node.type === "definition") return "";
  if ("children" in node) return node.children.map(previewText).join("");
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  return "";
}

function liveReasoningPreview(thinking: string): string {
  const text = thinking.trimEnd();
  const start = text.lastIndexOf("\n") + 1;
  // Parse only the current line. The full Markdown stays unmounted until opened.
  const line = text.slice(start, start + 320);
  return previewText(previewMarkdown.parse(line)).trim();
}

function UnpairedToolMessage({
  message,
  sessionId: suppliedSessionId,
}: {
  message: ChatMessage;
  sessionId?: string | undefined;
}) {
  const { t } = useTranslation("core");
  const { sessionId: slotSessionId } = usePluginUi();
  const sessionId = suppliedSessionId ?? slotSessionId;
  const readOutput = useCallback(
    (offset: number, signal: AbortSignal) =>
      conversationApi.readToolOutput(sessionId as SessionId, message.id, offset, signal),
    [sessionId, message.id],
  );
  return (
    <details className="tool-message">
      <summary>{t("tools.result")}</summary>
      {message.toolOutputLength !== undefined && sessionId ? (
        <AgentConsoleResult output={message.content} readOutput={readOutput} />
      ) : <pre>{message.content}</pre>}
    </details>
  );
}

export interface MessageBookmarks {
  readonly ids: readonly string[];
  readonly set: (messageId: string, bookmarked: boolean) => Promise<void>;
}

export const MessageView = memo(function MessageView({
  message,
  sessionId,
  canEdit = false,
  live = false,
  intermediate = false,
  showOutcome = true,
  sourceTarget = false,
  cliReasoningId,
  reasoningOpen,
  reasoningMatch,
  summaryMetrics,
  showReasoningMetrics = true,
  onQuote,
  bookmarks,
  deletion,
  after,
}: {
  readonly sessionId?: string | undefined;
  readonly after?: React.ReactNode;
  readonly message: ChatMessage;
  readonly canEdit?: boolean;
  readonly live?: boolean;
  readonly intermediate?: boolean;
  readonly showOutcome?: boolean;
  readonly sourceTarget?: boolean;
  readonly cliReasoningId?: string | undefined;
  readonly reasoningOpen?: boolean | undefined;
  readonly reasoningMatch?: ConversationFindMatch | undefined;
  readonly summaryMetrics?: ChatMessage["metrics"];
  readonly showReasoningMetrics?: boolean;
  readonly bookmarks?: MessageBookmarks | undefined;
  readonly deletion?: MessageDeletionContext | undefined;
  readonly onQuote?:
    | ((
        message: ChatMessage,
        mode?: "quote" | "restore" | "branch" | "edit" | "regenerate",
      ) => unknown | Promise<unknown>)
    | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const label = useLabel();
  const disclosures = useContext(ConversationDisclosureContext);
  const displayContent = displayMessageContent(message);
  const thinkingActive = live && !message.content;
  const thinkingDuration = message.reasoning?.durationMs ??
    (message.activityOrder === undefined ? message.metrics?.thinkingDurationMs : undefined);
  const cliReasoningTitle = thinkingActive ? label("思考中", "Thinking")
    : thinkingDuration === undefined || thinkingDuration <= 0 ? label("思考完毕", "Thought")
    : thinkingDuration < 1000 ? label("思考用时不到 1 秒", "Thought for less than 1s")
    : label(`思考用时 ${Math.floor(thinkingDuration / 1000)} 秒`, `Thought for ${Math.floor(thinkingDuration / 1000)}s`);
  const [copied, setCopied] = useState<"content" | "link">();
  const link = useContext(MessageLinkContext)?.(message.id);
  const { collapse, tools: showTools } = useInputPreferences();
  const [reasoningExpanded, setReasoningExpanded] = useState<boolean>();
  const savedReasoningOpen = cliReasoningId ? disclosures?.get("reasoning", message.id) ??
    disclosures?.get("reasoning", cliReasoningId) : undefined;
  const [copyError, setCopyError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const [previewImage, setPreviewImage] = useState<
    import("@yomni/contracts").Attachment | null
  >(null);
  const contentElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reasoningMatch) setReasoningExpanded(true);
  }, [reasoningMatch]);
  useEffect(() => {
    if (cliReasoningId && cliReasoningId !== message.id && savedReasoningOpen !== undefined)
      disclosures?.set("reasoning", message.id, savedReasoningOpen);
  }, [cliReasoningId, disclosures, message.id, savedReasoningOpen]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (plain = false): Promise<void> => {
    try {
      await navigator.clipboard.writeText(
        plain && message.role === "assistant" && contentElement.current
          ? messagePlainText(contentElement.current)
          : displayContent,
      );
      setCopied("content");
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  };
  const copyLink = async (href: string) => {
    try {
      await navigator.clipboard.writeText(href);
      setCopied("link");
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  };
  if (message.delegationReport) return <SubagentReport message={message} />;
  if (message.role === "tool")
    return !showTools ? <></> : <UnpairedToolMessage message={message} sessionId={sessionId} />;
  const showActions = !editing && !live && !intermediate &&
    (!!message.content || !!message.attachments?.length) &&
    !message.toolCalls?.length;
  const messageDate = showActions ? new Date(message.createdAt) : undefined;
  const timestamp = messageDate && Number.isFinite(messageDate.getTime())
    ? formatMessageTime(messageDate, i18n.language)
    : undefined;
  return (
    <ChatMessageSurface
      role={message.role === "user" ? "user" : "assistant"}
      data-message-id={message.id}
      data-message-role={message.role}
      data-message-phase={message.phase}
      data-source-target={sourceTarget || undefined}
      tabIndex={-1}
      className={`message-row ${message.role}${message.toolCalls?.length ? " tool-turn" : ""}${editing ? " is-editing" : ""}`}
    >
      <ChatAttachments
        items={(message.attachments ?? []).filter(
          (file) =>
            !file.mimeType.startsWith("image/") && !file.codeReviewAnnotation,
        )}
      />
      <CodeReviewAnnotations
        files={message.attachments ?? []}
        locale={i18n.language}
      />
      {(message.attachments ?? []).some((file) =>
        file.mimeType.startsWith("image/"),
      ) && (
        <div className="message-attachment-images">
          {message
            .attachments!.filter((file) => file.mimeType.startsWith("image/"))
            .map((file) => (
              <Tooltip key={file.id} content={file.name}>
                <button
                  type="button"
                  aria-label={t("attachments.openImage", { name: file.name })}
                  onClick={() => setPreviewImage(file)}
                >
                  <AttachmentThumbnail file={file} />
                </button>
              </Tooltip>
            ))}
        </div>
      )}
      <AttachmentImagePreview
        file={previewImage}
        onClose={() => setPreviewImage(null)}
      />
      {message.thinking && (
        <AgentReasoning
          {...(cliReasoningId ? { variant: "standard" } : {})}
          defaultOpen={cliReasoningId ? !collapse : reasoningOpen ?? !collapse}
          open={reasoningExpanded ?? savedReasoningOpen}
          onOpenChange={(open) => {
            setReasoningExpanded(open);
            if (cliReasoningId) disclosures?.set("reasoning", message.id, open);
          }}
          preview={thinkingActive && !cliReasoningId ? liveReasoningPreview(message.thinking) : undefined}
          title={
            cliReasoningId ? cliReasoningTitle : thinkingActive
              ? t("conversation.thinking")
              : message.activityOrder !== undefined
                ? i18n.language.startsWith("zh")
                  ? "推理摘要"
                  : "Reasoning summary"
                : i18n.language.startsWith("zh")
                  ? "思考完毕"
                  : "Thought"
          }
          running={thinkingActive}
          {...(showReasoningMetrics && summaryMetrics
            ? {
                tokens: i18n.language.startsWith("zh")
                  ? `整轮 ${summaryMetrics.thinkingTokensEstimated ? "≈" : ""}${formatTokens(summaryMetrics.thinkingTokens)} tokens`
                  : `${summaryMetrics.thinkingTokensEstimated ? "≈" : ""}${formatTokens(summaryMetrics.thinkingTokens)} tokens this turn`,
              }
            : showReasoningMetrics && (message.reasoning || message.metrics)
              ? {
                  duration: `${((message.reasoning?.durationMs ?? message.metrics?.thinkingDurationMs ?? 0) / 1000).toFixed(1)}s`,
                  tokens: `${(message.reasoning?.estimated ?? message.metrics?.thinkingTokensEstimated) ? "≈" : ""}${formatTokens(message.reasoning?.tokens ?? message.metrics?.thinkingTokens ?? 0)} tokens`,
                }
              : {})}
          content={
            <div className="markdown" dir="auto">
              <MessageMarkdown
                content={message.thinking}
                live={thinkingActive}
              />
            </div>
          }
        />
      )}
      {displayContent && (
        <div
          ref={contentElement}
          className={`message-content${message.role === "assistant" ? " markdown" : ""}`}
          dir="auto"
        >
          {editing ? (
            <div className="message-inline-edit">
              <textarea
                autoFocus
                aria-label={t("conversation.editMessage")}
                value={editText}
                disabled={editBusy}
                onChange={(event) => setEditText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setEditing(false);
                }}
              />
              <div className="message-inline-edit-actions">
                <button
                  type="button"
                  disabled={editBusy}
                  onClick={() => setEditing(false)}
                >
                  {t("queue.cancel")}
                </button>
                <button
                  type="button"
                  className="message-inline-edit-send"
                  disabled={
                    editBusy ||
                    (!editText.trim() && !message.attachments?.length)
                  }
                  onClick={() => {
                    setEditBusy(true);
                    void Promise.resolve(
                      onQuote?.({ ...message, content: editText }, "edit"),
                    )
                      .then(() => setEditing(false))
                      .catch((cause) => setEditError(String(cause)))
                      .finally(() => setEditBusy(false));
                  }}
                >
                  {t("conversation.send")}
                </button>
              </div>
            </div>
          ) : message.role === "assistant" ? (
            <MessageMarkdown content={message.content} live={live} embeds />
          ) : (
            sentSkillParts(displayContent).map((part, index) =>
              part.skill ? (
                <span
                  key={index}
                  className="message-inline-skill"
                  data-skill-id={part.skill.id}
                  title={part.skill.name}
                >
                  {part.skill.name}
                </span>
              ) : (
                part.text
              ),
            )
          )}
          {live && !message.toolCalls?.length && (
            <span className="stream-caret" />
          )}
        </div>
      )}
      {Children.count(after) > 0 && (
        <div className="message-after">{after}</div>
      )}
      {showActions && (
          <div className="message-actions">
            {timestamp && (
              <time
                className="message-time"
                dateTime={message.createdAt}
                title={timestamp.title}
              >
                {timestamp.text}
              </time>
            )}
            <Tooltip
              content={t(
                message.role === "user"
                  ? "conversation.copyMessage"
                  : "conversation.copyReply",
              )}
            >
              <button
                type="button"
                disabled={!message.content}
                aria-label={t(
                  message.role === "user"
                    ? "conversation.copyMessage"
                    : "conversation.copyReply",
                )}
                onClick={() => void copy()}
              >
                {copied === "content" ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </Tooltip>
            {link && (
              <Tooltip content={t("conversation.copyMessageLink")}>
                <button
                  type="button"
                  aria-label={t("conversation.copyMessageLink")}
                  onClick={() => void copyLink(link)}
                >
                  {copied === "link" ? <Check size={14} /> : <Link size={14} />}
                </button>
              </Tooltip>
            )}
            {message.role === "user" && canEdit && !live && onQuote && (
              <Tooltip content={t("conversation.editMessage")}>
                <button
                  type="button"
                  aria-label={t("conversation.editMessage")}
                  disabled={editBusy}
                  onClick={() => {
                    setEditText(displayContent);
                    setEditing(true);
                    setEditError("");
                  }}
                >
                  <Pencil size={14} />
                </button>
              </Tooltip>
            )}
            {message.role === "assistant" && !live && onQuote && (
              <>
                <Tooltip content={t("conversation.regenerate")}>
                  <button
                    type="button"
                    aria-label={t("conversation.regenerate")}
                    disabled={editBusy}
                    onClick={() => {
                      setEditBusy(true);
                      void Promise.resolve(onQuote(message, "regenerate"))
                        .catch((cause) => setEditError(String(cause)))
                        .finally(() => setEditBusy(false));
                    }}
                  >
                    <RotateCcw size={14} />
                  </button>
                </Tooltip>
                <Tooltip content={t("conversation.branch")}>
                  <button
                    type="button"
                    aria-label={t("conversation.branch")}
                    disabled={editBusy}
                    onClick={() => {
                      setEditBusy(true);
                      void Promise.resolve(onQuote(message, "branch"))
                        .catch((cause) => setEditError(String(cause)))
                        .finally(() => setEditBusy(false));
                    }}
                  >
                    <GitBranch size={14} />
                  </button>
                </Tooltip>
              </>
            )}
            {copyError && (
              <span role="status">{t("conversation.copyFailed")}</span>
            )}
          </div>
        )}
      {editError && <p role="alert">{editError}</p>}
      {showOutcome && message.outcome && message.outcome !== "completed" && (
        <p className="message-outcome">
          {t(`conversation.${message.outcome}`)}
        </p>
      )}
    </ChatMessageSurface>
  );
});
