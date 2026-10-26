import { MessageMarkdown } from "./MessageMarkdown";
import { Tooltip } from "@anypal/ui";
import {
  ChatAttachments,
  ChatMessageSurface,
  AgentReasoning,
} from "@anypal/ui";
import { messagePlainText } from "./message-plain-text";
import { downloadMessage } from "./message-export";
import {
  DeleteMessageTurn,
  type MessageDeletionContext,
} from "./DeleteMessageTurn";
import { Children, memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Ellipsis,
  FileDown,
  GitBranch,
  Pencil,
  Quote,
  RotateCcw,
  TextCursorInput,
} from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "@anypal/contracts";
import { formatTokens } from "./RunStatistics";
import { AttachmentThumbnail } from "./AttachmentThumbnail";
import { AttachmentImagePreview } from "./AttachmentImagePreview";
import { SubagentReport } from "./SubagentReport";
import { displayMessageContent } from "../../../../shared/conversation-identity";
import { sentSkillParts } from "./sent-skill-content";

export interface MessageBookmarks {
  readonly ids: readonly string[];
  readonly set: (messageId: string, bookmarked: boolean) => Promise<void>;
}

export const MessageView = memo(function MessageView({
  message,
  canEdit = false,
  live = false,
  intermediate = false,
  reasoningOpen,
  onQuote,
  bookmarks,
  deletion,
  after,
}: {
  readonly after?: React.ReactNode;
  readonly message: ChatMessage;
  readonly canEdit?: boolean;
  readonly live?: boolean;
  readonly intermediate?: boolean;
  readonly reasoningOpen?: boolean | undefined;
  readonly bookmarks?: MessageBookmarks | undefined;
  readonly deletion?: MessageDeletionContext | undefined;
  readonly onQuote?:
    | ((
        message: ChatMessage,
        mode?:
          | "quote"
          | "restore"
          | "branch"
          | "edit"
          | "regenerate"
          | "ask"
          | "explain"
          | "explore",
        passage?: string,
      ) => unknown | Promise<unknown>)
    | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const displayContent = displayMessageContent(message);
  const messageDate = new Date(message.createdAt);
  const validMessageDate = Number.isFinite(messageDate.getTime());
  const thinkingActive = live && !message.content;
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const [previewImage, setPreviewImage] = useState<
    import("@anypal/contracts").Attachment | null
  >(null);
  const contentElement = useRef<HTMLDivElement>(null);
  const [passage, setPassage] = useState<{
    text: string;
    top: number;
    left: number;
  }>();
  const selectionMenu = useRef<HTMLDivElement>(null);
  const passageRange = useRef<Range | undefined>(undefined);
  const selectPassage = () => {
    const selection = window.getSelection();
    if (
      !onQuote ||
      live ||
      message.role !== "assistant" ||
      !selection?.rangeCount ||
      selection.isCollapsed
    )
      return;
    const range = selection.getRangeAt(0);
    if (
      !contentElement.current?.contains(range.startContainer) ||
      !contentElement.current.contains(range.endContainer)
    )
      return;
    const text = selection.toString().trim();
    if (!text || text.length > 16000) return;
    const bounds = range.getBoundingClientRect();
    passageRange.current = range.cloneRange();
    setPassage({
      text,
      top: Math.max(8, Math.min(bounds.bottom + 8, innerHeight - 48)),
      left: Math.max(8, Math.min(bounds.left, innerWidth - 260)),
    });
  };
  useEffect(() => {
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!selectionMenu.current?.contains(target)) setPassage(undefined);
    };
    document.addEventListener("pointerdown", close);
    const position = () => {
      const range = passageRange.current;
      if (!range || !selectionMenu.current) return;
      if (
        !range.startContainer.isConnected ||
        !range.endContainer.isConnected
      ) {
        setPassage(undefined);
        return;
      }
      const bounds = range.getBoundingClientRect();
      if (bounds.bottom < 0 || bounds.top > innerHeight) {
        setPassage(undefined);
        return;
      }
      setPassage((current) =>
        current
          ? {
              ...current,
              top: Math.max(8, Math.min(bounds.bottom + 8, innerHeight - 48)),
              left: Math.max(8, Math.min(bounds.left, innerWidth - 260)),
            }
          : undefined,
      );
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPassage(undefined);
    };
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  useEffect(() => {
    passageRange.current = undefined;
    setPassage(undefined);
  }, [message.id, message.content, live]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (plain = false): Promise<void> => {
    try {
      await navigator.clipboard.writeText(
        plain && message.role === "assistant" && contentElement.current
          ? messagePlainText(contentElement.current)
          : displayContent,
      );
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  };
  if (message.delegationReport) return <SubagentReport message={message} />;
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
      data-message-id={message.id}
      data-message-role={message.role}
      data-message-phase={message.phase}
      tabIndex={-1}
      className={`message-row ${message.role}${message.toolCalls?.length ? " tool-turn" : ""}${editing ? " is-editing" : ""}`}
    >
      <ChatAttachments
        items={(message.attachments ?? []).filter(
          (file) => !file.mimeType.startsWith("image/"),
        )}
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
          defaultOpen={reasoningOpen}
          title={
            thinkingActive
              ? t("conversation.thinking")
              : i18n.language.startsWith("zh")
                ? "思考完毕"
                : "Thought"
          }
          running={thinkingActive}
          {...(message.reasoning || message.metrics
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
          onPointerUp={selectPassage}
          onContextMenu={(event) => {
            if (
              onQuote &&
              !live &&
              message.role === "assistant" &&
              window.getSelection()?.toString().trim()
            ) {
              selectPassage();
              event.preventDefault();
            }
          }}
        >
          {editing ? (
            <div className="message-inline-edit">
              <textarea
                autoFocus
                aria-label={t("conversation.editMessage")}
                value={editText}
                maxLength={100000}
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
            <MessageMarkdown content={message.content} live={live} />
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
      {Children.count(after) > 0 && <div className="message-after">{after}</div>}
      {passage &&
        onQuote &&
        !live &&
        createPortal(
          <div
            ref={selectionMenu}
            role="menu"
            aria-label={
              i18n.language.startsWith("zh") ? "选区操作" : "Passage actions"
            }
            className="message-actions-menu message-selection-menu"
            style={{ top: passage.top, left: passage.left }}
          >
            {(["ask", "explain", "explore"] as const).map((mode) => (
              <button
                key={mode}
                role="menuitem"
                type="button"
                disabled={editBusy}
                onClick={() => {
                  setEditBusy(true);
                  void Promise.resolve(onQuote?.(message, mode, passage.text))
                    .catch((cause) => setEditError(String(cause)))
                    .finally(() => {
                      setEditBusy(false);
                      setPassage(undefined);
                    });
                }}
              >
                <GitBranch size={15} />
                {i18n.language.startsWith("zh")
                  ? mode === "explore"
                    ? "带选区追问"
                    : mode === "ask"
                      ? "从选区提问"
                      : "解释选区"
                  : mode === "explore"
                    ? "Follow up with selection"
                    : mode === "ask"
                      ? "Ask about selection"
                      : "Explain selection"}
              </button>
            ))}
          </div>,
          document.body,
        )}
      {!editing &&
        !live &&
        !intermediate &&
        (message.content || !!message.attachments?.length) &&
        !message.toolCalls?.length && (
          <div className="message-actions">
            {validMessageDate && (
              <time
                className="message-time"
                dateTime={message.createdAt}
                title={messageDate.toLocaleString(i18n.language)}
              >
                {messageDate.toLocaleTimeString(i18n.language, {
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}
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
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </Tooltip>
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
      {message.outcome && message.outcome !== "completed" && (
        <p className="message-outcome">
          {t(`conversation.${message.outcome}`)}
        </p>
      )}
    </ChatMessageSurface>
  );
});
