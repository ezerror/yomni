import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";

import { useTranslation } from "react-i18next";

export function MessageBookmarkList({
  conversation,
  onJump,
}: {
  conversation: Conversation;
  onJump: (id: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const ids = new Set(conversation.bookmarkedMessageIds ?? []);
  const messages = conversation.messages.filter((message) =>
    ids.has(message.id),
  );
  if (!messages.length) return <></>;
  return (
    <details className="message-bookmarks">
      <summary>
        {t("conversation.bookmarks")} ({messages.length})
      </summary>
      {messages.length ? (
        <ul>
          {messages.map((message) => (
            <li key={message.id}>
              <button type="button" onClick={() => onJump(message.id)}>
                <span>
                  {t(
                    message.role === "user"
                      ? "conversation.bookmarkUser"
                      : "conversation.bookmarkAssistant",
                  )}
                </span>
                {" · "}
                {(
                  message.content.trim() ||
                  message.attachments?.map((file) => file.name).join(", ") ||
                  t("conversation.bookmarkEmpty")
                ).slice(0, 120)}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t("conversation.noBookmarks")}</p>
      )}
    </details>
  );
}
