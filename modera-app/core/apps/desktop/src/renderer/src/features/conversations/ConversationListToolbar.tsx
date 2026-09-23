import {
  Archive,
  ArchiveRestore,
  ListChecks,
  Pin,
  PinOff,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";

export type BatchAction = "pin" | "unpin" | "archive" | "delete";
export function ConversationListToolbar({
  archived,
  selecting,
  count,
  allSelected,
  busy,
  onArchiveView,
  onSelectMode,
  onSelectAll,
  onAction,
}: {
  readonly archived: boolean;
  readonly selecting: boolean;
  readonly count: number;
  readonly allSelected: boolean;
  readonly busy: boolean;
  readonly onArchiveView: () => void;
  readonly onSelectMode: () => void;
  readonly onSelectAll: () => void;
  readonly onAction: (action: BatchAction) => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  return (
    <div className="conversation-list-tools">
      <div className="conversation-list-heading">
        <span>
          {t(archived ? "conversations.archived" : "navigation.conversations")}
        </span>
        <button
          type="button"
          disabled={busy}
          title={t(
            selecting
              ? "conversations.exitSelection"
              : "conversations.multiSelect",
          )}
          aria-label={t(
            selecting
              ? "conversations.exitSelection"
              : "conversations.multiSelect",
          )}
          aria-pressed={selecting}
          onClick={onSelectMode}
        >
          {selecting ? <X size={14} /> : <ListChecks size={14} />}
        </button>
        <button
          type="button"
          disabled={busy}
          title={t(
            archived ? "conversations.showActive" : "conversations.showArchive",
          )}
          aria-label={t(
            archived ? "conversations.showActive" : "conversations.showArchive",
          )}
          aria-pressed={archived}
          onClick={onArchiveView}
        >
          <ArchiveIcon size={14} />
        </button>
      </div>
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
            <button
              key={action}
              type="button"
              disabled={busy || !count}
              title={t(`conversations.${label}`)}
              aria-label={t(`conversations.${label}`)}
              onClick={() => onAction(action)}
            >
              <Icon size={14} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
