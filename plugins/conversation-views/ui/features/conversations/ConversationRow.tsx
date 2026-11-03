import type { ConversationWorkflowSummary as ConversationSummary } from "@anypal/contracts/conversation-workflow";
import { SidebarRowStatus } from "../../app/SidebarRowStatus";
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
  Eye,
  EyeOff,
  MessageSquare,
} from "@anypal/ui/icons";
import { Menu, type MenuItem } from "@anypal/ui/menu";
import { useTranslation } from "react-i18next";

import { ConversationTitle } from "./ConversationTitle";
import { InlineConversationTitle } from "./InlineConversationTitle";
import { BackgroundTasks } from "./BackgroundTasks";
import type { TaskSnapshot } from "@anypal/contracts";

export type ConversationAction =
  | "pin"
  | "pin-project"
  | "pin-global"
  | "archive"
  | "rename"
  | "hide"
  | "delete"
  | "read";
interface Props {
  readonly unread?: boolean | undefined;
  readonly menuItems?: MenuItem[] | undefined;
  readonly projectLabel?: string | undefined;
  readonly background?: readonly TaskSnapshot[];
  readonly backgroundFailures: readonly TaskSnapshot[];
  readonly onDismissBackgroundFailure: (id: string) => Promise<void>;
  readonly activity?: "running" | "waiting" | "failed" | "approval" | undefined;
  readonly item: ConversationSummary;
  readonly active: boolean;
  readonly busy: boolean;
  readonly selecting: boolean;
  readonly selected: boolean;
  readonly editing: boolean;
  readonly onRename: (title: string) => Promise<void>;
  readonly onEndEdit: () => void;
  readonly onSelect: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onAction: (action: ConversationAction) => void;
}

export function ConversationRow({
  unread,
  menuItems: batchItems,
  projectLabel,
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
    { action: "rename", label: "rename", Icon: Pencil },
    {
      action: "pin",
      label: item.pinned ? "unpin" : "pin",
      Icon: item.pinned ? PinOff : Pin,
    },
    { action: "read", label: unread ? "markRead" : "markUnread", Icon: Eye },
    {
      action: "archive",
      label: item.archived ? "restore" : "archive",
      Icon: item.archived ? ArchiveRestore : Archive,
    },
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
          <button
            type="button"
            className="conversation"
            data-sidebar-session={item.id}
            aria-current={active ? "page" : undefined}
            aria-pressed={selected || undefined}
            onClick={onSelect}
            disabled={busy}
            title={[
              item.title,
              activity && t(`conversations.activity.${activity}`),
              projectLabel,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {!activity &&
              (item.pinned ? (
                <Pin size={14} selected={active || selected} />
              ) : (
                <MessageSquare size={15} selected={active || selected} />
              ))}
            <span
              className={`conversation-row-content${activity ? " has-activity" : ""}`}
            >
              <ConversationTitle title={item.title} />
              {(activity || projectLabel || item.delegationSource) && (
                <span className="conversation-row-meta">
                  {activity && (
                    <small
                      className={`conversation-activity-label ${activity}`}
                    >
                      {t(`conversations.activity.${activity}`)}
                    </small>
                  )}
                  {item.delegationSource && (
                    <small className="conversation-project-tag">
                      {t("conversation.subagent")}
                    </small>
                  )}
                  {projectLabel && (
                    <small
                      className="conversation-project-tag"
                      title={projectLabel}
                    >
                      {projectLabel}
                    </small>
                  )}
                </span>
              )}
            </span>
          </button>
        </>
      )}
    </>
  );
  const className = `conversation-row${active ? " active" : ""}${selected ? " selected" : ""}`;
  if (editing) return <div className={className}>{content}</div>;
  const menuItems: MenuItem[] = actions.map(({ action, label, Icon }) => ({
    label: t(`conversations.${label}`),
    icon: Icon,
    disabled: busy,
    separatorBefore: action === "archive",
    onSelect: () => onAction(action),
  }));
  menuItems.splice(2, 0, {
    label: t("conversations.pinScope"),
    icon: Pin,
    disabled: busy,
    children: [
      {
        label: t("conversations.pinProject"),
        disabled: !item.projectId,
        checked: !!item.pinned && item.pinScope === "project",
        onSelect: () => onAction("pin-project"),
      },
      {
        label: t("conversations.pinGlobal"),
        checked: !!item.pinned && item.pinScope !== "project",
        onSelect: () => onAction("pin-global"),
      },
    ],
  });
  return (
    <Menu
      className={className}
      label={t("conversations.actions", { title: item.title })}
      items={batchItems ?? menuItems}
    >
      {content}
      {!selecting &&
        !editing &&
        (activity ||
          unread ||
          background.length > 0 ||
          backgroundFailures.length > 0) && (
          <SidebarRowStatus>
            {activity && (
              <span
                className={`conversation-activity ${activity}`}
                role="status"
                aria-label={t(`conversations.activity.${activity}`)}
              >
                {activity === "running" ? (
                  <LoaderCircle size={15} />
                ) : activity === "waiting" || activity === "approval" ? (
                  <MessageCircleQuestion size={15} />
                ) : (
                  <AlertCircle size={15} />
                )}
              </span>
            )}
            {unread && (
              <span className="sidebar-status-unread">
                <span
                  className="conversation-unread-dot conversation-unread-marker"
                  aria-label={t("conversations.unread")}
                />
              </span>
            )}
            <BackgroundTasks
              tasks={background}
              failures={backgroundFailures}
              onDismiss={onDismissBackgroundFailure}
            />
          </SidebarRowStatus>
        )}
      <button
        type="button"
        className="conversation-pin"
        data-project-pinned={
          (!!item.pinned && item.pinScope === "project") || undefined
        }
        disabled={busy}
        aria-label={t(
          item.pinned ? "conversations.unpin" : "conversations.pin",
        )}
        onClick={() => onAction("pin")}
      >
        {item.pinned ? <PinOff size={14} /> : <Pin size={14} />}
      </button>
    </Menu>
  );
}
