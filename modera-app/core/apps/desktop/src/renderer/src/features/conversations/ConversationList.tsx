import { useConversationActivity } from "./useConversationActivity";
import { useBackgroundTasks } from "./BackgroundTasks";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ConversationPatch,
  ConversationSummary,
  SessionId,
} from "@modera/contracts";
import { ChatSidebarSection } from "@modera/ui";
import { groupConversations } from "./groupConversations";
import { ConversationRow, type ConversationAction } from "./ConversationRow";
import { ConversationDeleteDialog } from "./ConversationDeleteDialog";
import {
  ConversationListToolbar,
  type BatchAction,
} from "./ConversationListToolbar";
import "./conversations.css";

export interface ConversationListProps {
  readonly scopeKey?: string | undefined;
  readonly resetKey?: number | undefined;
  readonly scopeDescription?: string | undefined;
  readonly projectLabels?: Readonly<Record<string, string>> | undefined;
  readonly scopeLabel?: string | undefined;
  readonly items: readonly ConversationSummary[];
  readonly activeId: SessionId | undefined;
  readonly archived: boolean;
  readonly onArchiveView: (archived: boolean) => void;
  readonly onSelect: (id: SessionId) => void;
  readonly onUpdate: (id: SessionId, patch: ConversationPatch) => Promise<void>;
  readonly onDelete: (
    id: SessionId,
    forgetDerivedData?: boolean,
  ) => Promise<void>;
}

export function ConversationList({
  scopeKey,
  resetKey,
  scopeDescription,
  projectLabels,
  scopeLabel,
  items,
  activeId,
  archived,
  onArchiveView,
  onSelect,
  onUpdate,
  onDelete,
}: ConversationListProps): React.JSX.Element {
  const activity = useConversationActivity();
  const background = useBackgroundTasks();
  const { t } = useTranslation("core");
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const listRef = useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<SessionId | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useState<Set<SessionId>>(new Set());
  const [deleting, setDeleting] = useState<SessionId[] | null>(null);
  const [limit, setLimit] = useState(20);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    setSelected(new Set());
    setSelecting(false);
    setEditing(null);
    setError("");
    setLimit(20);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [archived, showHidden, scopeKey, resetKey]);
  useEffect(() => {
    setShowHidden(false);
  }, [scopeKey, resetKey]);
  const groups = groupConversations(
    items.filter((item) =>
      showHidden ? item.hidden === true : item.hidden !== true,
    ),
    archived,
    now,
  );
  const activePosition = groups
    .filter((group) => group.key !== "pinned")
    .flatMap((group) => group.items)
    .findIndex((item) => item.id === activeId);
  useEffect(() => {
    if (activePosition >= 20)
      setLimit((value) => Math.max(value, activePosition + 1));
  }, [activePosition, activeId, scopeKey, resetKey]);
  let remaining = limit;
  const displayedGroups = groups
    .map((group) => {
      if (group.key === "pinned") return group;
      const displayed = group.items.slice(0, remaining);
      remaining -= displayed.length;
      return { ...group, items: displayed };
    })
    .filter((group) => group.items.length > 0);
  const hasMore =
    displayedGroups.reduce((count, group) => count + group.items.length, 0) <
    groups.reduce((count, group) => count + group.items.length, 0);
  const visibleIds = displayedGroups.flatMap((group) =>
    group.items.map((item) => item.id),
  );
  const selectedIds = visibleIds.filter((id) => selected.has(id));
  useEffect(() => {
    if (!activeId) return;
    const frame = window.requestAnimationFrame(() => {
      listRef.current
        ?.querySelector<HTMLElement>("[aria-current='page']")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeId, visibleIds.length, scopeKey]);
  function toggle(ids: readonly SessionId[]): void {
    if (locked.current) return;
    setSelected((previous) => {
      const next = new Set(previous);
      const remove = ids.every((id) => next.has(id));
      ids.forEach((id) => {
        if (remove) next.delete(id);
        else next.add(id);
      });
      return next;
    });
  }
  async function perform(
    ids: readonly SessionId[],
    action: BatchAction,
    forgetDerivedData = false,
  ): Promise<void> {
    if (locked.current) throw new Error(t("conversations.saving"));
    locked.current = true;
    setBusy(true);
    setError("");
    const failed: SessionId[] = [];
    const messages: string[] = [];
    try {
      // Partial failures retain only failed selections for retry.
      for (const id of ids) {
        try {
          if (action === "delete") await onDelete(id, forgetDerivedData);
          else
            await onUpdate(
              id,
              action === "archive"
                ? { archived: !archived }
                : { pinned: action === "pin" },
            );
        } catch (cause) {
          failed.push(id);
          messages.push(String(cause));
        }
      }
      setSelected(new Set(failed));
      if (action === "delete") setDeleting(failed.length ? failed : null);
      if (failed.length)
        throw new Error(
          t("conversations.batchFailed", { count: failed.length }) +
            " " +
            messages[0],
        );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  function batch(ids: SessionId[], action: BatchAction): void {
    if (!ids.length || locked.current) return;
    if (action === "delete") {
      setDeleting(ids);
      return;
    }
    void perform(ids, action).catch((cause: unknown) =>
      setError(String(cause)),
    );
  }
  function act(item: ConversationSummary, action: ConversationAction): void {
    if (action === "hide") {
      void onUpdate(item.id, { hidden: !item.hidden }).catch((cause) =>
        setError(String(cause)),
      );
      return;
    }
    if (action === "rename") {
      setEditing(item.id);
      return;
    }
    batch([item.id], action === "pin" && item.pinned ? "unpin" : action);
  }
  return (
    <>
      <ChatSidebarSection>
        <ConversationListToolbar
          scopeDescription={scopeDescription}
          scopeLabel={scopeLabel}
          archived={archived}
          showHidden={showHidden}
          selecting={selecting}
          count={selectedIds.length}
          allSelected={
            visibleIds.length > 0 && selectedIds.length === visibleIds.length
          }
          busy={busy}
          onArchiveView={() => onArchiveView(!archived)}
          onHiddenView={() => setShowHidden((value) => !value)}
          onSelectMode={() => {
            setEditing(null);
            setSelected(new Set());
            setSelecting(!selecting);
          }}
          onSelectAll={() => toggle(visibleIds)}
          onAction={(action) => batch(selectedIds, action)}
        />
        <nav
          ref={listRef}
          className="conversation-list"
          aria-label={t(
            archived ? "conversations.archived" : "navigation.conversations",
          )}
        >
          {displayedGroups.map((group) => (
            <section
              key={group.key}
              className="conversation-group"
              aria-label={t(`conversations.${group.key}`)}
            >
              <h3>
                {selecting && (
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={group.items.every((item) => selected.has(item.id))}
                    aria-label={t("conversations.selectGroup", {
                      group: t(`conversations.${group.key}`),
                    })}
                    onChange={() => toggle(group.items.map((item) => item.id))}
                  />
                )}
                {t(`conversations.${group.key}`)}
              </h3>
              {group.items.map((item) => (
                <ConversationRow
                  projectLabel={projectLabels?.[item.projectId]}
                  key={item.id}
                  item={item}
                  activity={activity[item.id]}
                  background={background.tasks.filter(
                    (task) => task.sessionId === item.id,
                  )}
                  backgroundFailures={background.failures.filter(
                    (failure) => failure.sessionId === item.id,
                  )}
                  onDismissBackgroundFailure={background.dismiss}
                  active={activeId === item.id}
                  busy={busy}
                  selecting={selecting}
                  selected={selected.has(item.id)}
                  editing={editing === item.id}
                  onRename={(title) => onUpdate(item.id, { title })}
                  onEndEdit={() =>
                    setEditing((current) =>
                      current === item.id ? null : current,
                    )
                  }
                  onSelect={() =>
                    selecting ? toggle([item.id]) : onSelect(item.id)
                  }
                  onAction={(action) => act(item, action)}
                />
              ))}
            </section>
          ))}
          {hasMore && (
            <button
              type="button"
              className="conversation-list-more"
              onClick={() => setLimit((value) => value + 20)}
            >
              {t("conversations.showMore")}
            </button>
          )}
          {!groups.length && (
            <p className="conversation-empty">
              {t(
                archived ? "conversations.emptyArchive" : "conversations.empty",
              )}
            </p>
          )}
          {error && (
            <p role="alert" className="run-error">
              {error}
            </p>
          )}
        </nav>
      </ChatSidebarSection>
      {deleting && (
        <ConversationDeleteDialog
          count={deleting.length}
          onClose={() => setDeleting(null)}
          onConfirm={(forgetDerivedData) =>
            perform(deleting, "delete", forgetDerivedData)
          }
        />
      )}
    </>
  );
}
