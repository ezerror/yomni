import { MessageMarkdown } from "./MessageMarkdown";
import { Tooltip } from "@modera/ui";
import {
  ChatAttachments,
  ChatMessageSurface,
  AgentReasoning,
} from "@modera/ui";
import { messagePlainText } from "./message-plain-text";
import { downloadMessage } from "./message-export";
import {
  DeleteMessageTurn,
  type MessageDeletionContext,
} from "./DeleteMessageTurn";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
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
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "@modera/contracts";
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
  live = false,
  intermediate = false,
  reasoningOpen,
  onQuote,
  bookmarks,
  deletion,
}: {
  readonly message: ChatMessage;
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
  const thinkingActive = live && !message.content;
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const [previewImage, setPreviewImage] = useState<
    import("@modera/contracts").Attachment | null
  >(null);
  const contentElement = useRef<HTMLDivElement>(null);
  const moreActions = useRef<HTMLDetailsElement>(null);
  const actionsMenu = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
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
      if (
        moreActions.current &&
        !moreActions.current.contains(target) &&
        !actionsMenu.current?.contains(target)
      ) {
        moreActions.current.open = false;
        setMenuOpen(false);
      }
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
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const position = () => {
      const anchor = moreActions.current?.querySelector("summary");
      const menu = actionsMenu.current;
      if (!anchor || !menu) return;
      const rect = anchor.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const below = rect.bottom + 6;
      const above = rect.top - menuRect.height - 6;
      const top =
        below + menuRect.height <= window.innerHeight - 8 || above < 8
          ? below
          : above;
      const left =
        message.role === "user" ? rect.right - menuRect.width : rect.left;
      setMenuPosition({
        top: Math.max(
          8,
          Math.min(top, window.innerHeight - menuRect.height - 8),
        ),
        left: Math.max(
          8,
          Math.min(left, window.innerWidth - menuRect.width - 8),
        ),
      });
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [menuOpen, message.role]);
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
                aria-label={t("conversation.editResend")}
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
            <Tooltip content={t("conversation.copyMarkdown")}>
              <button
                type="button"

                disabled={!message.content}
                aria-label={t("conversation.copyMarkdown")}
                onClick={() => void copy()}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </Tooltip>
            {message.role === "user" && onQuote && (
              <Tooltip content={t("conversation.editResend")}>
                <button
                  type="button"
                  aria-label={t("conversation.editResend")}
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
            <details
              ref={moreActions}
              className="message-actions-more"
              onToggle={(event) => setMenuOpen(event.currentTarget.open)}
            >
              <Tooltip content={t("conversation.moreActions")}>
                <summary aria-label={t("conversation.moreActions")}>
                  <Ellipsis size={18} />
                </summary>
              </Tooltip>
              {menuOpen &&
                createPortal(
                  <div
                    ref={actionsMenu}
                    className="message-actions-menu"
                    style={menuPosition}
                    onClick={(event) => {
                      if (
                        (event.target as Element).closest("button") &&
                        !(event.target as Element).closest(".message-delete")
                      ) {
                        moreActions.current!.open = false;
                        setMenuOpen(false);
                      }
                    }}
                  >
                    <section
                      className="message-menu-group"
                      aria-label={t("conversation.menuCopy")}
                    >
                      <span className="message-menu-heading">
                        {t("conversation.menuCopy")}
                      </span>
                      <button
                        type="button"
                        disabled={!message.content}
                        aria-label={t("conversation.copyPlain")}
                        onClick={() => void copy(true)}
                      >
                        <Copy size={15} />
                        {t("conversation.copyPlain")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            downloadMessage(message);
                          } catch (cause) {
                            setEditError(String(cause));
                          }
                        }}
                      >
                        <FileDown size={15} />
                        {t("conversation.exportMarkdown")}
                      </button>
                    </section>
                    {(bookmarks || (!live && onQuote)) && (
                      <section
                        className="message-menu-group"
                        aria-label={t("conversation.menuOrganize")}
                      >
                        <span className="message-menu-heading">
                          {t("conversation.menuOrganize")}
                        </span>
                        {bookmarks && (
                          <button
                            type="button"
                            disabled={editBusy}
                            aria-pressed={bookmarks.ids.includes(message.id)}
                            onClick={() => {
                              setEditBusy(true);
                              setEditError("");
                              void bookmarks
                                .set(
                                  message.id,
                                  !bookmarks.ids.includes(message.id),
                                )
                                .catch((cause) => setEditError(String(cause)))
                                .finally(() => setEditBusy(false));
                            }}
                          >
                            {bookmarks.ids.includes(message.id) ? (
                              <BookmarkCheck size={15} />
                            ) : (
                              <Bookmark size={15} />
                            )}
                            {t(
                              bookmarks.ids.includes(message.id)
                                ? "conversation.removeBookmark"
                                : "conversation.addBookmark",
                            )}
                          </button>
                        )}
                        {!live && onQuote && (
                          <button
                            type="button"
                            disabled={!message.content}
                            aria-label={t("conversation.quote")}
                            onClick={() => onQuote(message)}
                          >
                            <Quote size={15} />
                            {t("conversation.quote")}
                          </button>
                        )}
                      </section>
                    )}
                    {!live && onQuote && (
                      <section
                        className="message-menu-group"
                        aria-label={t("conversation.menuContinue")}
                      >
                        <span className="message-menu-heading">
                          {t("conversation.menuContinue")}
                        </span>
                        <button
                          type="button"
                          aria-label={t("conversation.restoreInput")}
                          onClick={() => onQuote(message, "restore")}
                        >
                          <TextCursorInput size={15} />
                          {t("conversation.restoreInput")}
                        </button>
                        <button
                          type="button"
                          aria-label={t("conversation.branch")}
                          onClick={() =>
                            void Promise.resolve(
                              onQuote(message, "branch"),
                            ).catch((cause) => setEditError(String(cause)))
                          }
                        >
                          <GitBranch size={15} />
                          {t("conversation.branch")}
                        </button>
                        {message.role === "assistant" && (
                          <button
                            type="button"
                            disabled={editBusy}
                            onClick={() => {
                              setEditBusy(true);
                              setEditError("");
                              void Promise.resolve(
                                onQuote(message, "regenerate"),
                              )
                                .catch((cause) => setEditError(String(cause)))
                                .finally(() => setEditBusy(false));
                            }}
                          >
                            <RotateCcw size={15} />
                            {t("conversation.regenerate")}
                          </button>
                        )}
                      </section>
                    )}
                    {deletion && (
                      <section
                        className="message-menu-group message-menu-manage"
                        aria-label={t("conversation.menuManage")}
                      >
                        <span className="message-menu-heading">
                          {t("conversation.menuManage")}
                        </span>
                        <DeleteMessageTurn
                          key={deletion.sessionId + message.id}
                          messageId={message.id}
                          context={deletion}
                        />
                      </section>
                    )}
                  </div>,
                  moreActions.current?.closest(".desktop-appearance") ??
                    document.body,
                )}
            </details>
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
