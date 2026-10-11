import { Tooltip } from "@modera/ui";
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
} from "lucide-react";
import { useTranslation } from "react-i18next";

export type BatchAction = "pin" | "unpin" | "archive" | "delete";
export function ConversationListToolbar({
  scopeControl,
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
  readonly scopeControl?: React.ReactNode;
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
  return (
    <div className="conversation-list-tools">
      <div className="conversation-list-heading">
        <span>
          {scopeControl ?? scopeLabel ?? t("navigation.conversations")}
          {archived && <small> · {t("conversations.archived")}</small>}
          {showHidden && <small> · {t("conversations.hidden")}</small>}
        </span>
        <Tooltip
          content={t(
            selecting
              ? "conversations.exitSelection"
              : "conversations.multiSelect",
          )}
        >
          <button
            type="button"
            disabled={busy}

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
        </Tooltip>
        <Tooltip
          content={t(
            showHidden
              ? "conversations.showNormal"
              : "conversations.showHidden",
          )}
        >
          <button
            type="button"
            disabled={busy}
            aria-label={t(
              showHidden
                ? "conversations.showNormal"
                : "conversations.showHidden",
            )}
            aria-pressed={showHidden}
            onClick={onHiddenView}
          >
            {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
        </Tooltip>
        <Tooltip
          content={t(
            archived ? "conversations.showActive" : "conversations.showArchive",
          )}
        >
          <button
            type="button"
            disabled={busy}

            aria-label={t(
              archived
                ? "conversations.showActive"
                : "conversations.showArchive",
            )}
            aria-pressed={archived}
            onClick={onArchiveView}
          >
            <ArchiveIcon size={14} />
          </button>
        </Tooltip>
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
        </div>
      )}
    </div>
  );
}
