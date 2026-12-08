import { Checkbox, SidebarGroupToggle } from "@yomni/ui";
import { Menu, type MenuItem } from "@yomni/ui/menu";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  PanelLeft,
  List,
  FolderOpen,
  ArrowDownUp,
  SquarePen,
  ChevronDown,
  ChevronRight,
  Archive,
  ArchiveRestore,
  ListChecks,
  Pin,
  PinOff,
  Trash2,
  X,
  Eye,
  EyeOff,
  ArrowLeft,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";

export type BatchAction = "pin" | "unpin" | "archive" | "delete";
export function ConversationListToolbar({
  compactControls = false,
  allowHiddenView = true,
  detailed = false,
  onConversationStyle,
  unread,
  layout,
  onLayout,
  onNew,
  showProjectChats,
  onShowProjectChats,
  sortMode = "recent",
  onSort,
  collapsed,
  onToggle,
  pinnedScope = false,
  scopeDescription,
  scopeLabel,
  archived,
  showHidden,
  selecting,
  count,
  allSelected,
  busy,
  onArchiveView,
  onHiddenView,
  onSelectMode,
  onSelectAll,
  onAction,
}: {
  readonly compactControls?: boolean;
  readonly allowHiddenView?: boolean;
  readonly detailed?: boolean;
  readonly onConversationStyle?: ((style: "classic" | "cards") => void) | undefined;
  readonly unread?: boolean;
  readonly layout?: string | undefined;
  readonly onLayout?: ((value: string) => void) | undefined;
  readonly onNew?: (() => void) | undefined;
  readonly showProjectChats?: boolean | undefined;
  readonly onShowProjectChats?: (() => void) | undefined;
  readonly sortMode?: string;
  readonly onSort?: (mode: string) => void;
  readonly collapsed?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly pinnedScope?: boolean;
  readonly scopeDescription?: string | undefined;
  readonly scopeLabel?: string | undefined;
  readonly archived: boolean;
  readonly showHidden: boolean;
  readonly selecting: boolean;
  readonly count: number;
  readonly allSelected: boolean;
  readonly busy: boolean;
  readonly onArchiveView: () => void;
  readonly onHiddenView: () => void;
  readonly onSelectMode: () => void;
  readonly onSelectAll: () => void;
  readonly onAction: (action: BatchAction) => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  const items: MenuItem[] = [
    {
      label: t(
        selecting ? "conversations.exitSelection" : "conversations.multiSelect",
      ),
      icon: selecting ? X : ListChecks,
      disabled: busy,
      onSelect: onSelectMode,
    },
    {
      label: t(
        archived ? "conversations.showActive" : "conversations.showArchive",
      ),
      icon: ArchiveIcon,
      disabled: busy,
      onSelect: onArchiveView,
    },
    {
      label: t(
        showHidden ? "conversations.showNormal" : "conversations.showHidden",
      ),
      icon: showHidden ? Eye : EyeOff,
      disabled: busy,
      onSelect: onHiddenView,
    },
  ];
  return (
    <div className="conversation-list-tools">
      {!compactControls && (
        <Menu
          className={
            "conversation-list-heading" + (onNew ? " has-new-conversation" : "")
          }
          label={t("conversations.listActions")}
          items={
            collapsed !== undefined
              ? [
                  ...(onLayout
                    ? [
                        {
                          label: t("navigation.organizeSidebar"),
                          icon: PanelLeft,
                          children: [
                            {
                              label: t("navigation.byProject"),
                              icon: FolderOpen,
                              checked: layout === "projects",
                              onSelect: () => onLayout("projects"),
                            },
                            {
                              label: t("navigation.merged"),
                              icon: List,
                              checked: layout === "merged",
                              onSelect: () => onLayout("merged"),
                            },
                          ],
                        },
                        {
                          label: t("navigation.chatSort"),
                          icon: ArrowDownUp,
                          children: [
                            {
                              label: t("navigation.recentSort"),
                              checked: sortMode === "recent",
                              onSelect: () => onSort?.("recent"),
                            },
                            {
                              label: t("navigation.manualSort"),
                              checked: sortMode === "manual",
                              onSelect: () => onSort?.("manual"),
                            },
                          ],
                        },
                      ]
                    : [
                        {
                          label: t("navigation.recentSort"),
                          checked: sortMode === "recent",
                          onSelect: () => onSort?.("recent"),
                        },
                        {
                          label: t("navigation.manualSort"),
                          checked: sortMode === "manual",
                          onSelect: () => onSort?.("manual"),
                        },
                      ]),
                  ...(onConversationStyle ? [{
                    label: t("navigation.conversationStyle"),
                    icon: List,
                    children: (["classic", "cards"] as const).map((style) => ({
                      label: t(`navigation.conversationStyle.${style}`),
                      checked: detailed === (style === "cards"),
                      onSelect: () => onConversationStyle(style),
                    })),
                  }] : []),
                  ...(onShowProjectChats
                    ? [
                        {
                          label: t("navigation.showProjectChats"),
                          checked: Boolean(showProjectChats),
                          separatorBefore: true,
                          onSelect: onShowProjectChats,
                        },
                      ]
                    : []),
                ]
              : items.filter((_, index) => allowHiddenView || index !== 2)
          }
        >
          <div className="conversation-list-heading-text">
            {collapsed !== undefined ? (
              <SidebarGroupToggle
                className="sidebar-group-toggle"
                expanded={!collapsed}
                onToggle={() => onToggle?.()}
              >
                <h2>{scopeLabel ?? t("navigation.conversations")}</h2>
                {unread && (
                  <span
                    className="conversation-unread-dot"
                    aria-label={t("conversations.unread")}
                  />
                )}
              </SidebarGroupToggle>
            ) : (
              <h2>{scopeLabel ?? t("navigation.conversations")}</h2>
            )}
            {scopeDescription && !archived && !showHidden && (
              <p>{scopeDescription}</p>
            )}
            {(archived || showHidden) && (
              <p>
                {[
                  archived && t("conversations.archived"),
                  showHidden && t("conversations.hidden"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          {onNew && (
            <Tooltip content={t("conversation.new")}>
              <button
                className="recent-new-conversation"
                type="button"
                aria-label={t("conversation.new")}
                onClick={onNew}
              >
                <SquarePen size={15} />
              </button>
            </Tooltip>
          )}
        </Menu>
      )}
      {(archived || showHidden) && (
        <button
          className="conversation-list-back"
          type="button"
          disabled={busy}
          onClick={() => {
            if (archived) onArchiveView();
            if (showHidden) onHiddenView();
          }}
        >
          <ArrowLeft size={14} />
          {t("conversations.showActive")}
        </button>
      )}
      {selecting && (
        <div className="conversation-batch-toolbar">
          <div className="conversation-batch-selection">
            <Checkbox
              checked={allSelected}
              disabled={busy}
              onCheckedChange={() => onSelectAll()}
              label={t("conversations.selectAll")}
            />
            <span>{t("conversations.selectedCount", { count })}</span>
          </div>
          {(
            [
              ["pin", Pin, "pin"],
              ["unpin", PinOff, "unpin"],
              ["archive", ArchiveIcon, archived ? "restore" : "archive"],
              ["delete", Trash2, "delete"],
            ] as const
          ).map(([action, Icon, label]) => (
            <Tooltip key={action} content={t(`conversations.${label}`)}>
              <button
                type="button"
                disabled={busy || !count}
                aria-label={t(`conversations.${label}`)}
                onClick={() => onAction(action)}
              >
                <Icon size={14} />
              </button>
            </Tooltip>
          ))}
          <Tooltip content={t("conversations.exitSelection")}>
            <button
              type="button"
              disabled={busy}
              aria-label={t("conversations.exitSelection")}
              onClick={onSelectMode}
            >
              <X size={14} />
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
