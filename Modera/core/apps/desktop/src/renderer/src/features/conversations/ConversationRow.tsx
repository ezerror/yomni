import {
  LoaderCircle,
  Pause,
  MessageCircleQuestion,
  AlertCircle,
  Archive,
  ArchiveRestore,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConversationSummary } from "@modera/contracts";
import { InlineConversationTitle } from "./InlineConversationTitle";
import { BackgroundTasks } from "./BackgroundTasks";
import type { BackgroundTask } from "@modera/contracts";

export type ConversationAction = "pin" | "archive" | "rename" | "delete";
interface Props {
  readonly background?: readonly BackgroundTask[];
  readonly activity?: "running" | "waiting" | "failed" | "paused" | undefined;
  readonly item: ConversationSummary;
  readonly active: boolean;
  readonly busy: boolean;
  readonly selecting: boolean;
  readonly selected: boolean;
  readonly editing: boolean;
  readonly onRename: (title: string) => Promise<void>;
  readonly onEndEdit: () => void;
  readonly onSelect: () => void;
  readonly onAction: (action: ConversationAction) => void;
}

export function ConversationRow({
  item,
  activity,
  background = [],
  active,
  busy,
  selecting,
  selected,
  editing,
  onRename,
  onEndEdit,
  onSelect,
  onAction,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const actions = [
    {
      action: "pin",
      label: item.pinned ? "unpin" : "pin",
      Icon: item.pinned ? PinOff : Pin,
    },
    { action: "rename", label: "rename", Icon: Pencil },
    {
      action: "archive",
      label: item.archived ? "restore" : "archive",
      Icon: item.archived ? ArchiveRestore : Archive,
    },
    { action: "delete", label: "delete", Icon: Trash2 },
  ] as const;
  return (
    <div
      className={`conversation-row${active ? " active" : ""}${selected ? " selected" : ""}`}
    >
      {editing ? (
        <InlineConversationTitle
          title={item.title}
          onSave={onRename}
          onClose={onEndEdit}
        />
      ) : (
        <>
          {selecting && (
            <input
              className="conversation-checkbox"
              type="checkbox"
              checked={selected}
              disabled={busy}
              aria-label={t("conversations.selectItem", { title: item.title })}
              onChange={onSelect}
            />
          )}
          <button
            type="button"
            className="conversation"
            title={item.title}
            aria-current={active ? "page" : undefined}
            onClick={onSelect}
            disabled={busy}
          >
            {activity && (
              <span
                className={`conversation-activity ${activity}`}
                title={
                  activity === "paused"
                    ? t("conversation.pausedShort")
                    : activity === "running"
                      ? "运行中 / Running"
                      : activity === "waiting"
                        ? "等待你的回答 / Waiting for you"
                        : "执行失败 / Failed"
                }
                role="status"
              >
                {activity === "paused" ? (
                  <Pause size={15} />
                ) : activity === "running" ? (
                  <LoaderCircle size={15} />
                ) : activity === "waiting" ? (
                  <MessageCircleQuestion size={15} />
                ) : (
                  <AlertCircle size={15} />
                )}
              </span>
            )}
            {item.pinned && <Pin size={12} />}
            <span>{item.title}</span>
          </button>
        </>
      )}
      {!selecting && !editing && <BackgroundTasks tasks={background} />}
      {!selecting && !editing && (
        <details
          className="conversation-actions"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}
        >
          <summary
            aria-label={t("conversations.actions", { title: item.title })}
            title={t("conversations.more")}
          >
            <MoreHorizontal size={16} />
          </summary>
          <div className="conversation-action-menu">
            {actions.map(({ action, label, Icon }) => (
              <button
                key={action}
                type="button"
                disabled={busy}
                className={action === "delete" ? "danger" : ""}
                onClick={(event) => {
                  const details = event.currentTarget.closest("details");
                  if (details) details.open = false;
                  onAction(action);
                }}
              >
                <Icon size={14} />
                {t(`conversations.${label}`)}
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
