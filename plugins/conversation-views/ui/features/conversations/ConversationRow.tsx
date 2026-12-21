import { useEffect, useId, useRef, useState } from "react";
import { conversationLink } from "@yomni/contracts/application-ui";
import type { ConversationWorkflowSummary as ConversationSummary } from "@yomni/contracts/conversation-workflow";
import type { WorktreeIdentity } from "@yomni/contracts/worktrees";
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
  Link,
} from "@yomni/ui/icons";
import type { MenuItem } from "@yomni/ui/menu";
import {
  workspaceAge,
  SidebarConversationCardContent,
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
  readonly showCardProject: boolean;
  readonly detailed: boolean;
  readonly worktree?: WorktreeIdentity | undefined;
  readonly now: number;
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

export function ConversationRow({
  detailed,
  pinScopeEnabled = true,
  unread,
  menuItems: batchItems,
  projectLabel,
  showCardProject,
  worktree,
  now,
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
  const title = item.title || t("conversation.new");
  const descriptionId = useId();
  const intent = useRef<AbortController | undefined>(undefined);
  const cancelIntent = () => intent.current?.abort();
  useEffect(() => cancelIntent, [item.id, conversationView, selecting, editing, busy]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState<"copied" | "failed">();
  const time = workspaceAge(item.updatedAt, i18n.language, now);
  const cardProjectLabel = showCardProject ? projectLabel : undefined;
  const workspace = worktree && {
    name: worktree.primary && (worktree.branch || worktree.commit) ? undefined : worktree.name,
    branch: worktree.branch,
    commit: worktree.commit,
    primary: worktree.primary,
  };
  const agent = item.agent?.name === "Codex CLI" ? "Codex" : item.agent?.name;
  const statusLabel = [
    activity && t(`conversations.activity.${activity}`),
    unread && t("conversations.unread"),
  ].filter(Boolean).join(" · ") || undefined;
  const activityIcon = activity === "running" ? (
    <LoaderCircle size={detailed ? 13 : 15} />
  ) : activity === "waiting" || activity === "approval" ? (
    <MessageCircleQuestion size={detailed ? 13 : 15} />
  ) : (
    <AlertCircle size={detailed ? 13 : 15} />
  );
  const leading = detailed && (activity || unread) && (
    <span className="conversation-card-state">
      {activity && (
        <span className={`conversation-activity ${activity}`}>
          {activityIcon}
        </span>
      )}
      {unread && <span className="conversation-unread-dot" data-with-activity={!!activity || undefined} />}
    </span>
  );
  const detail = item.delegationSource ? t("conversation.subagent") : undefined;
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
            title={title}
            project={projectLabel}
            activity={detailed ? statusLabel : activity && t(`conversations.activity.${activity}`)}
            worktree={detailed ? workspace : undefined}
            agent={detailed ? agent : undefined}
            time={time}
          >
            <button
              type="button"
              className="conversation"
              data-sidebar-session={item.id}
              aria-label={title}
              aria-describedby={detailed && (cardProjectLabel || workspace || detail || agent || statusLabel) ? descriptionId : undefined}
              aria-current={active ? "page" : undefined}
              aria-pressed={selected || undefined}
              onPointerEnter={(event) => {
                if (!conversationView || active || busy || selecting || event.buttons ||
                    event.pointerType !== "mouse" || item.deletedAt || item.hidden || item.archived) return;
                cancelIntent();
                const controller = new AbortController();
                intent.current = controller;
                const button = event.currentTarget;
                const timer = window.setTimeout(() => {
                  if (button.isConnected && button.matches(":hover") && !document.hidden)
                    conversationView.suggest(item.id, controller.signal);
                }, 180);
                controller.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
              }}
              onPointerLeave={cancelIntent}
              onPointerDown={cancelIntent}
              onMouseDown={(event) => {
                // Avoid a focus round trip through the list before the next editor takes focus.
                if (event.button === 0 && !selecting) event.preventDefault();
              }}
              onClick={onSelect}
              disabled={busy}
            >
              {detailed ? <SidebarConversationCardContent
                title={title}
                project={cardProjectLabel}
                worktree={workspace}
                agent={agent}
                leading={leading}
                statusLabel={statusLabel}
                detail={detail}
                descriptionId={descriptionId}
              /> : <>
                <SidebarOverflowTitle className="conversation-row-title">{title}</SidebarOverflowTitle>
                {time && !selecting && !activity && !unread && !background.length && !backgroundFailures.length && (
                  <time className="conversation-row-time" dateTime={time.value}>{time.label}</time>
                )}
              </>}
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
      card={detailed}
      className={`${className} yomni-sidebar-title-row`}
      actionsLabel={t("conversations.actions", { title })}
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
        ((!detailed && (activity || unread)) || background.length > 0 ||
          backgroundFailures.length > 0) && (
          <SidebarRowStatus>
            {!detailed && activity && (
              <span className={`conversation-activity ${activity}`} role="status" aria-label={t(`conversations.activity.${activity}`)}>
                {activityIcon}
              </span>
            )}
            {!detailed && unread && (
              <span className="sidebar-status-unread">
                <span className="conversation-unread-dot conversation-unread-marker" aria-label={t("conversations.unread")} />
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
