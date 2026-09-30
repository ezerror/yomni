import { Tooltip } from "@modera/ui";
import {
  LoaderCircle,
  MessageCircleQuestion,
  AlertCircle,
  Archive,
  ArchiveRestore,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import { Menu, type MenuItem } from "@modera/ui";
import { useTranslation } from "react-i18next";
import type { ConversationSummary } from "@modera/contracts";
import { InlineConversationTitle } from "./InlineConversationTitle";
import { BackgroundTasks } from "./BackgroundTasks";
import type { BackgroundTask, BackgroundTaskFailure } from "@modera/contracts";

export type ConversationAction = "pin" | "archive" | "rename" | "delete";
interface Props {
  readonly background?: readonly BackgroundTask[];
  readonly backgroundFailures: readonly BackgroundTaskFailure[];
  readonly onDismissBackgroundFailure: (id: string) => Promise<void>;
  readonly activity?: "running" | "waiting" | "failed" | undefined;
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
  backgroundFailures,
  onDismissBackgroundFailure,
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
  const content = (
    <>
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
          <Tooltip content={item.title}><button
            type="button"
            className="conversation"

            aria-current={active ? "page" : undefined}
            onClick={onSelect}
            disabled={busy}
          >
            {activity && (
              <Tooltip content={
                  activity === "running"
                      ? "运行中 / Running"
                      : activity === "waiting"
                        ? "等待你的回答 / Waiting for you"
                        : "执行失败 / Failed"
                }><span
                className={`conversation-activity ${activity}`}

                role="status"
              >
                {activity === "running" ? (
                  <LoaderCircle size={15} />
                ) : activity === "waiting" ? (
                  <MessageCircleQuestion size={15} />
                ) : (
                  <AlertCircle size={15} />
                )}
              </span></Tooltip>
            )}
            {item.pinned && <Pin size={12} />}
            <span>{item.title}</span>
          </button></Tooltip>
        </>
      )}
      {!selecting && !editing && <BackgroundTasks tasks={background} failures={backgroundFailures} onDismiss={onDismissBackgroundFailure} />}
    </>
  );
  const className = `conversation-row${active ? " active" : ""}${selected ? " selected" : ""}`;
  if (selecting || editing) return <div className={className}>{content}</div>;
  const menuItems: MenuItem[] = actions.map(({ action, label, Icon }) => ({
    label: t(`conversations.${label}`),
    icon: Icon,
    disabled: busy,
    danger: action === "delete",
    onSelect: () => onAction(action),
  }));
  return (
    <Menu
      className={className}
      label={t("conversations.actions", { title: item.title })}
      items={menuItems}
    >
      {content}
    </Menu>
  );
}
