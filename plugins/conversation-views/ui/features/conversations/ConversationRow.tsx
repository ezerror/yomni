import { useState } from "react";
import { conversationLink } from "@yomni/contracts/application-ui";
import type { ConversationWorkflowSummary as ConversationSummary } from "@yomni/contracts/conversation-workflow";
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
  Link,
  MessageSquare,
} from "@yomni/ui/icons";
import type { MenuItem } from "@yomni/ui/menu";
import {
  SidebarConversationPreview,
  SidebarConversationRow,
  SidebarOverflowTitle,
} from "@yomni/ui";
import { useTranslation } from "react-i18next";

import { InlineConversationTitle } from "./InlineConversationTitle";
import { BackgroundTasks } from "./BackgroundTasks";
import type { TaskSnapshot } from "@yomni/contracts";
import { useConversationViewSelection, type ConversationViewStore } from "../chat/conversation-view";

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
  readonly pinScopeEnabled?: boolean;
  readonly unread?: boolean | undefined;
  readonly menuItems?: MenuItem[] | undefined;
  readonly projectLabel?: string | undefined;
  readonly background?: readonly TaskSnapshot[];
  readonly backgroundFailures: readonly TaskSnapshot[];
  readonly onDismissBackgroundFailure: (id: string) => Promise<void>;
  readonly activity?: "running" | "waiting" | "failed" | "approval" | undefined;
  readonly item: ConversationSummary;
  readonly active: boolean;
  readonly conversationView?: ConversationViewStore | undefined;
  readonly busy: boolean;
  readonly selecting: boolean;
  readonly selected: boolean;
  readonly editing: boolean;
  readonly onRename: (title: string) => Promise<void>;
  readonly onEndEdit: () => void;
  readonly onSelect: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onAction: (action: ConversationAction) => void;
}

const relativeTime = {
  en: new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" }),
  zh: new Intl.RelativeTimeFormat("zh", { numeric: "auto", style: "short" }),
};
const ageUnits = [
  [365 * 86400, "year"],
  [30 * 86400, "month"],
  [7 * 86400, "week"],
  [86400, "day"],
  [3600, "hour"],
  [60, "minute"],
] as const;

function conversationAge(value: string, locale: string) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return;
  const age = Math.max(0, Math.floor((Date.now() - time) / 1000));
  const [unitSeconds, unit] = ageUnits.find(([size]) => age >= size) ?? [1, "second"];
  const formatter = relativeTime[locale.startsWith("zh") ? "zh" : "en"];
  return { value, label: formatter.format(-Math.floor(age / unitSeconds), unit) };
}

export function ConversationRow({
  pinScopeEnabled = true,
  unread,
  menuItems: batchItems,
  projectLabel,
  item,
  activity,
  background = [],
  backgroundFailures,
  onDismissBackgroundFailure,
  active: initiallyActive,
  conversationView,
  busy,
  selecting,
  selected,
  editing,
  onRename,
  onEndEdit,
  onSelect,
  onAction,
}: Props): React.JSX.Element {
  const active = useConversationViewSelection(
    conversationView,
    (conversation) => conversation?.id === item.id,
    initiallyActive,
  );
  const { t, i18n } = useTranslation("core");
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState<"copied" | "failed">();
  const link = conversationLink({ sessionId: item.id });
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
          <SidebarConversationPreview
            open={menuOpen || selecting ? false : undefined}
            title={item.title}
            project={projectLabel}
            activity={activity && t(`conversations.activity.${activity}`)}
            time={conversationAge(item.updatedAt, i18n.language)}
          >
            <button
              type="button"
              className="conversation"
              data-sidebar-session={item.id}
              aria-current={active ? "page" : undefined}
              aria-pressed={selected || undefined}
              onClick={onSelect}
              disabled={busy}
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
                <SidebarOverflowTitle className="conversation-row-title">
                  {item.title}
                </SidebarOverflowTitle>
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
                      <small className="conversation-project-tag">
                        {projectLabel}
                      </small>
                    )}
                  </span>
                )}
              </span>
            </button>
          </SidebarConversationPreview>
        </>
      )}
      {linkFeedback && (
        <span className="yomni-visually-hidden" role="status">
          {t(linkFeedback === "copied" ? "conversation.linkCopied" : "conversation.copyFailed")}
        </span>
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
  if (pinScopeEnabled)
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
  if (link)
    menuItems.splice(1, 0, {
      label: t("conversation.copyConversationLink"),
      icon: Link,
      disabled: busy,
      onSelect: async () => {
        setLinkFeedback(undefined);
        try {
          await navigator.clipboard.writeText(link);
          setLinkFeedback("copied");
        } catch {
          setLinkFeedback("failed");
        }
      },
    });
  return (
    <SidebarConversationRow
      className={`${className} yomni-sidebar-title-row`}
      actionsLabel={t("conversations.actions", { title: item.title })}
      onOpenChange={setMenuOpen}
      items={batchItems ?? menuItems}
      quickAction={
        selecting
          ? undefined
          : {
              label: t(
                item.pinned ? "conversations.unpin" : "conversations.pin",
              ),
              icon: item.pinned ? <PinOff size={14} /> : <Pin size={14} />,
              disabled: busy,
              projectPinned: !!item.pinned && item.pinScope === "project",
              onSelect: () => onAction("pin"),
            }
      }
      status={
        !selecting &&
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
        )
      }
    >
      {content}
    </SidebarConversationRow>
  );
}
