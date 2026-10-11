import { Menu, Tooltip, type MenuItem } from "@modera/ui";
import {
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
} from "lucide-react";
import { useTranslation } from "react-i18next";

export type BatchAction = "pin" | "unpin" | "archive" | "delete";
export function ConversationListToolbar({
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
      <Menu
        className="conversation-list-heading"
        label={t("conversations.listActions")}
        items={items}
      >
        <div className="conversation-list-heading-text">
          <h2 title={scopeLabel}>
            {scopeLabel ?? t("navigation.conversations")}
          </h2>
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
      </Menu>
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
          <label>
            <input
              type="checkbox"
              checked={allSelected}
              disabled={busy}
              onChange={onSelectAll}
              aria-label={t("conversations.selectAll")}
            />
            {t("conversations.selectedCount", { count })}
          </label>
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
