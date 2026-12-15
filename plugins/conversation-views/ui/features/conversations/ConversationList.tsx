import type { ConversationWorkflowSummary as ConversationSummary } from "@yomni/contracts/conversation-workflow";
import { SidebarDropIndicator } from "../../app/SidebarDropIndicator";
import {
  insertSidebarEntry,
  sidebarDropEdge,
  type SidebarDropEdge,
} from "../../app/sidebar-drag";
import {
  useConversationUnread,
  setConversationUnread,
  useConversationSelection,
  conversationSelectionAnchor,
  conversationSelectionAnchorElement,
  setConversationSelectionAnchor,
} from "./conversation-read-state";
import { Menu, type MenuItem } from "@yomni/ui/menu";
import { Pin, PinOff, Eye, Archive, Trash2, Plus } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { SidebarReveal } from "@yomni/ui/animated-sidebar";
import { useConversationActivity } from "./useConversationActivity";
import { conversationStatusIds } from "./conversation-status";
import { useBackgroundTasks } from "./BackgroundTasks";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { ConversationPatch, SessionId } from "@yomni/contracts";
import { ChatSidebarSection } from "@yomni/ui/chat";
import { groupConversations } from "./groupConversations";
import { ConversationRow, type ConversationAction } from "./ConversationRow";
import { sidebarWorktreeFor, type SidebarWorktrees } from "./useSidebarWorktrees";
import { ConversationDeleteDialog } from "./ConversationDeleteDialog";
import {
  ConversationListToolbar,
  type BatchAction,
} from "./ConversationListToolbar";
import { useConversationViewSelection, type ConversationViewStore } from "../chat/conversation-view";
import "./conversations.css";

export interface ConversationListProps {
  readonly allItems?: readonly ConversationSummary[] | undefined;
  readonly layout?: string | undefined;
  readonly onLayout?: ((value: string) => void) | undefined;
  readonly onNew?: (() => void) | undefined;
  readonly showProjectChats?: boolean | undefined;
  readonly onShowProjectChats?: (() => void) | undefined;
  readonly flat?: boolean | undefined;
  readonly scrollActive?: boolean | ((id: SessionId) => boolean) | undefined;
  readonly onAttention?: ((id: SessionId) => void) | undefined;
  readonly managementRequest?:
    | { action: "archive" | "hidden" | "select" | "active"; key: number }
    | undefined;
  readonly compactControls?: boolean | undefined;
  readonly includeHidden?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly initialLimit?: number | undefined;
  readonly scopeKey?: string | undefined;
  readonly resetKey?: number | undefined;
  readonly scopeDescription?: string | undefined;
  readonly projectLabels?: Readonly<Record<string, string>> | undefined;
  readonly worktrees?: SidebarWorktrees | undefined;
  readonly detailed?: boolean;
  readonly onConversationStyle?: ((style: "classic" | "cards") => void) | undefined;
  readonly scopeLabel?: string | undefined;
  readonly items: readonly ConversationSummary[];
  readonly activeId: SessionId | undefined;
  readonly conversationView?: ConversationViewStore | undefined;
  readonly archived: boolean;
  readonly onArchiveView: (archived: boolean) => void;
  readonly onSelect: (id: SessionId) => void;
  readonly onUpdate: (id: SessionId, patch: ConversationPatch) => Promise<void>;
  readonly onDelete: (
    id: SessionId,
    forgetDerivedData?: boolean,
  ) => Promise<void>;
}

function RevealConversationSelection({
  activeId: previousId,
  view,
  orderedIds,
  visibleIds,
  listRef,
  scopeKey,
  resetKey,
  scrollActive,
  revealBeyondLimit,
  initialLimit,
  setLimit,
}: {
  activeId: SessionId | undefined;
  view: ConversationViewStore | undefined;
  orderedIds: readonly SessionId[];
  visibleIds: readonly SessionId[];
  listRef: RefObject<HTMLElement | null>;
  scopeKey: string | undefined;
  resetKey: number | undefined;
  scrollActive: NonNullable<ConversationListProps["scrollActive"]>;
  revealBeyondLimit: boolean;
  initialLimit: number;
  setLimit: (update: (previous: number) => number) => void;
}) {
  const activeId = useConversationViewSelection(view, (item) => item?.id, previousId);
  const activePosition = activeId ? orderedIds.indexOf(activeId) : -1;
  const shouldScroll = !!activeId && visibleIds.includes(activeId) &&
    (typeof scrollActive === "function" ? scrollActive(activeId) : scrollActive);
  useEffect(() => {
    if (revealBeyondLimit && activePosition >= initialLimit)
      setLimit((value) => Math.max(value, activePosition + 1));
  }, [activePosition, activeId, scopeKey, resetKey, initialLimit, revealBeyondLimit, setLimit]);
  useEffect(() => {
    if (!shouldScroll) return;
    const frame = window.requestAnimationFrame(() => {
      listRef.current
        ?.querySelector<HTMLElement>("[aria-current='page']")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeId, listRef, scopeKey, shouldScroll]);
  return null;
}

export function ConversationList({
  includeHidden = false,
  compactControls = false,
  allItems,
  layout,
  onLayout,
  onNew,
  showProjectChats,
  onShowProjectChats,
  flat = false,
  scrollActive = true,
  onAttention,
  managementRequest,
  compact = false,
  initialLimit = 20,
  scopeKey,
  resetKey,
  scopeDescription,
  projectLabels,
  worktrees,
  detailed = false,
  onConversationStyle,
  scopeLabel,
  items,
  activeId,
  conversationView,
  archived: archivedView,
  onArchiveView: onArchiveViewChange,
  onSelect,
  onUpdate,
  onDelete,
}: ConversationListProps): React.JSX.Element {
  const unread = useConversationUnread();
  const activity = useConversationActivity();
  const background = useBackgroundTasks();
  const statusIds = conversationStatusIds(
    unread,
    activity,
    background.tasks,
    background.failures,
  );
  const { t } = useTranslation("core");
  const preferenceKey = "yomni.sidebar.order." + (scopeKey ?? "default");
  const [sortMode, setSortMode] = useState(
    () =>
      (compact || scopeKey === "recent-work"
        ? localStorage.getItem("yomni.sidebar.project-sort")
        : localStorage.getItem(preferenceKey + ".mode")) ?? "recent",
  );
  const [manualOrder, setManualOrder] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem(preferenceKey) ?? "[]",
      );
      return Array.isArray(saved)
        ? saved.filter((id): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  });
  const dragged = useRef<SessionId | undefined>(undefined);
  const [dropTarget, setDropTarget] = useState<{
    id: SessionId;
    edge: SidebarDropEdge;
  } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (!compact && scopeKey !== "recent-work") return;
    const apply = (event: Event) => {
      const mode = (event as CustomEvent<string>).detail;
      setSortMode(mode);
      localStorage.setItem(preferenceKey + ".mode", mode);
    };
    window.addEventListener("yomni.sidebar-project-sort", apply);
    return () => window.removeEventListener("yomni.sidebar-project-sort", apply);
  }, [compact, preferenceKey, scopeKey]);
  useEffect(() => {
    if (sortMode !== "manual") return;
    const ids = items
      .filter(
        (item) =>
          (includeHidden || !item.hidden) && !item.archived && !item.deletedAt,
      )
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((item) => item.id);
    setManualOrder((previous) => {
      const additions = ids.filter((id) => !previous.includes(id));
      if (!additions.length) return previous;
      const next = [...previous, ...additions];
      localStorage.setItem(preferenceKey, JSON.stringify(next));
      return next;
    });
  }, [items, sortMode, preferenceKey]);
  const [treeArchived, setTreeArchived] = useState(false);
  const archived = compact ? treeArchived : archivedView;
  const onArchiveView = compact ? setTreeArchived : onArchiveViewChange;
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const listRef = useRef<HTMLElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<SessionId | null>(null);
  const [selecting, setSelecting] = useState(false);
  const requestedSelection = useRef(false);
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useConversationSelection();
  const [deleting, setDeleting] = useState<SessionId[] | null>(null);
  const [limit, setLimit] = useState(initialLimit);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    requestedSelection.current = false;
  }, [scopeKey, resetKey]);
  useEffect(() => {
    setSelected(new Set());
    setSelecting(requestedSelection.current);
    setEditing(null);
    setError("");
    setLimit(initialLimit);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [archived, showHidden, scopeKey, resetKey, initialLimit]);
  useEffect(() => {
    setShowHidden(false);
  }, [scopeKey, resetKey]);
  useEffect(() => {
    if (!managementRequest) return;
    requestedSelection.current = managementRequest.action === "select";
    if (managementRequest.action !== "select")
      setTreeArchived(managementRequest.action === "archive");
    setShowHidden(managementRequest.action === "hidden");
    setSelecting(managementRequest.action === "select");
  }, [managementRequest]);
  const calendarGroups = groupConversations(
    items.filter(
      (item) =>
        Boolean(item.archived) === archived &&
        (includeHidden || !item.hidden) &&
        !item.deletedAt,
    ),
    archived,
    now,
  );
  const groups =
    (flat || compact) && calendarGroups.length
      ? [
          {
            key: "today" as const,
            items: calendarGroups
              .flatMap((group) => group.items)
              .sort(
                (a, b) =>
                  (compact
                    ? Number(
                        !!b.pinned &&
                          (includeHidden || b.pinScope === "project"),
                      ) -
                      Number(
                        !!a.pinned &&
                          (includeHidden || a.pinScope === "project"),
                      )
                    : 0) ||
                  (sortMode === "manual"
                    ? (manualOrder.indexOf(a.id) < 0
                        ? 99999
                        : manualOrder.indexOf(a.id)) -
                      (manualOrder.indexOf(b.id) < 0
                        ? 99999
                        : manualOrder.indexOf(b.id))
                    : b.updatedAt.localeCompare(a.updatedAt)) ||
                  a.id.localeCompare(b.id),
              ),
          },
        ]
      : calendarGroups;
  const orderedIds = groups
    .filter((group) => group.key !== "pinned")
    .flatMap((group) => group.items)
    .map((item) => item.id);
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
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (compact || !hasMore || (flat && collapsed) || !sentinel) return;
    // Lists share the sidebar scroller; project lists do not scroll themselves.
    let root: HTMLElement | null = listRef.current;
    while (root && !/(auto|scroll)/.test(getComputedStyle(root).overflowY)) {
      root = root.parentElement;
    }
    let expanded = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || expanded) return;
        expanded = true;
        setLimit((value) => value + 20);
      },
      { root, rootMargin: "0px 0px 160px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    hasMore,
    limit,
    visibleIds.length,
    flat,
    collapsed,
    scopeKey,
    resetKey,
    compact,
  ]);
  const selectedIds = [...selected].filter((id) =>
    (allItems ?? items).some(
      (item) =>
        item.id === id &&
        Boolean(item.archived) === archived &&
        (includeHidden || !item.hidden) &&
        !item.deletedAt,
    ),
  );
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
                : { pinned: action === "pin", pinScope: "global" },
            );
        } catch (cause) {
          failed.push(id);
        }
      }
      setSelected(new Set(failed));
      if (action === "delete") setDeleting(failed.length ? failed : null);
      if (failed.length)
        throw new Error(
          t("conversations.batchFailed", { count: failed.length }),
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
      setError(t("conversations.batchFailed", { count: ids.length })),
    );
  }
  function act(item: ConversationSummary, action: ConversationAction): void {
    if (action === "pin-project" || action === "pin-global") {
      void onUpdate(item.id, {
        pinned: true,
        pinScope: action === "pin-project" ? "project" : "global",
      }).catch((cause) =>
        setError(t("conversations.batchFailed", { count: 1 })),
      );
      return;
    }
    if (action === "read") {
      setConversationUnread([item.id], !unread.has(item.id));
      return;
    }
    if (action === "hide") {
      void onUpdate(item.id, { hidden: includeHidden || !item.hidden }).catch(
        (cause) => setError(t("conversations.batchFailed", { count: 1 })),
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
      <RevealConversationSelection
        activeId={activeId}
        view={conversationView}
        orderedIds={orderedIds}
        visibleIds={visibleIds}
        listRef={listRef}
        scopeKey={scopeKey}
        resetKey={resetKey}
        scrollActive={scrollActive}
        revealBeyondLimit={!compact}
        initialLimit={initialLimit}
        setLimit={setLimit}
      />
      <ChatSidebarSection
        className={compact ? "conversation-tree-list" : undefined}
      >
        {(!compact || archived || showHidden || selecting) && (
          <ConversationListToolbar
            detailed={detailed}
            onConversationStyle={onConversationStyle}
            compactControls={compactControls}
            layout={layout}
            onLayout={onLayout}
            onNew={compact ? undefined : onNew}
            showProjectChats={showProjectChats}
            onShowProjectChats={onShowProjectChats}
            sortMode={sortMode}
            onSort={(mode) => {
              setSortMode(mode);
              localStorage.setItem(preferenceKey + ".mode", mode);
              if (scopeKey === "recent-work") {
                localStorage.setItem("yomni.sidebar.project-sort", mode);
                window.dispatchEvent(
                  new CustomEvent("yomni.sidebar-project-sort", {
                    detail: mode,
                  }),
                );
              }
              if (mode === "manual" && !manualOrder.length) {
                const ids = groups.flatMap((group) =>
                  group.items.map((item) => item.id),
                );
                setManualOrder(ids);
                localStorage.setItem(preferenceKey, JSON.stringify(ids));
              }
            }}
            unread={
              collapsed &&
              items.some(
                (item) =>
                  statusIds.has(item.id) &&
                  !item.archived &&
                  (includeHidden || !item.hidden) &&
                  !item.deletedAt,
              )
            }
            collapsed={flat ? collapsed : undefined}
            onToggle={() => setCollapsed((value) => !value)}
            pinnedScope={scopeKey === "personal"}
            scopeDescription={scopeDescription}
            scopeLabel={scopeLabel}
            archived={archived}
            showHidden={showHidden}
            allowHiddenView={!includeHidden}
            selecting={selecting}
            count={selectedIds.length}
            allSelected={
              visibleIds.length > 0 && selectedIds.length === visibleIds.length
            }
            busy={busy}
            onArchiveView={() => {
              requestedSelection.current = false;
              onArchiveView(!archived);
            }}
            onHiddenView={() => {
              requestedSelection.current = false;
              setShowHidden((value) => !value);
            }}
            onSelectMode={() => {
              requestedSelection.current = false;
              setEditing(null);
              setSelected(new Set());
              setSelecting(!selecting);
            }}
            onSelectAll={() => toggle(visibleIds)}
            onAction={(action) => batch(selectedIds, action)}
          />
        )}
        <SidebarReveal open={!(flat && collapsed)}>
          <nav
            ref={listRef}
            className="conversation-list"
            data-conversation-style={detailed ? "cards" : "classic"}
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
                {!compact && !flat && (
                  <h3>
                    {selecting && (
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={group.items.every((item) =>
                          selected.has(item.id),
                        )}
                        aria-label={t("conversations.selectGroup", {
                          group: t(`conversations.${group.key}`),
                        })}
                        onChange={() =>
                          toggle(group.items.map((item) => item.id))
                        }
                      />
                    )}
                    {t(`conversations.${group.key}`)}
                  </h3>
                )}
                {group.items.map((item) => (
                  <div
                    className="conversation-sort-item"
                    key={item.id}
                    draggable={!busy && editing !== item.id}
                    onDragStart={(event) => {
                      event.stopPropagation();
                      dragged.current = item.id;
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(
                        "application/x-yomni-conversation",
                        item.id,
                      );
                    }}
                    onDragEnd={() => {
                      dragged.current = undefined;
                      setDropTarget(null);
                    }}
                    onDragOver={(event) => {
                      if (!dragged.current || dragged.current === item.id)
                        return;
                      event.preventDefault();
                      event.stopPropagation();
                      event.dataTransfer.dropEffect = "move";
                      setDropTarget({
                        id: item.id,
                        edge: sidebarDropEdge(
                          event.clientY,
                          event.currentTarget.getBoundingClientRect(),
                        ),
                      });
                    }}
                    onDragLeave={(event) => {
                      if (
                        !(event.relatedTarget instanceof Node) ||
                        !event.currentTarget.contains(event.relatedTarget)
                      )
                        setDropTarget(null);
                    }}
                    onDrop={(event) => {
                      const source = dragged.current;
                      dragged.current = undefined;
                      setDropTarget(null);
                      if (!source || source === item.id) return;
                      event.preventDefault();
                      const current = groups.flatMap((value) =>
                        value.items.map((entry) => entry.id),
                      );
                      const ids = insertSidebarEntry(
                        current,
                        source,
                        item.id,
                        dropTarget?.id === item.id
                          ? dropTarget.edge
                          : sidebarDropEdge(
                              event.clientY,
                              event.currentTarget.getBoundingClientRect(),
                            ),
                      );
                      event.stopPropagation();
                      setSortMode("manual");
                      localStorage.setItem(preferenceKey + ".mode", "manual");
                      if (compact || scopeKey === "recent-work") {
                        localStorage.setItem(
                          "yomni.sidebar.project-sort",
                          "manual",
                        );
                        window.dispatchEvent(
                          new CustomEvent("yomni.sidebar-project-sort", {
                            detail: "manual",
                          }),
                        );
                      }
                      setManualOrder(ids);
                      localStorage.setItem(preferenceKey, JSON.stringify(ids));
                    }}
                  >
                    {dropTarget?.id === item.id && (
                      <SidebarDropIndicator edge={dropTarget.edge} />
                    )}
                    <ConversationRow
                      detailed={detailed}
                      pinScopeEnabled={!includeHidden}
                      projectLabel={item.projectId ? projectLabels?.[item.projectId] : undefined}
                      showCardProject={!compact || scopeKey === "__merged_projects__"}
                      worktree={sidebarWorktreeFor(item, worktrees)}
                      now={now.getTime()}
                      key={item.id}
                      item={item}
                      activity={activity[item.id]}
                      background={background.tasks.filter(
                        (task) => task.binding.sessionId === item.id,
                      )}
                      backgroundFailures={background.failures.filter(
                        (failure) => failure.binding.sessionId === item.id,
                      )}
                      onDismissBackgroundFailure={background.dismiss}
                      active={activeId === item.id}
                      conversationView={conversationView}
                      busy={busy}
                      unread={unread.has(item.id)}
                      selecting={selecting}
                      selected={selected.has(item.id)}
                      editing={editing === item.id}
                      onRename={(title) => onUpdate(item.id, { title })}
                      onEndEdit={() =>
                        setEditing((current) =>
                          current === item.id ? null : current,
                        )
                      }
                      onSelect={(event) => {
                        if (selecting) {
                          toggle([item.id]);
                          return;
                        }
                        if (event.shiftKey) {
                          const rangeButtons = [
                            ...document.querySelectorAll<HTMLButtonElement>(
                              ".app-sidebar [data-sidebar-session]",
                            ),
                          ]
                            .filter(
                              (button) =>
                                button.checkVisibility() &&
                                !button.closest("[inert]"),
                            )
                            .sort(
                              (a, b) =>
                                a.getBoundingClientRect().top -
                                b.getBoundingClientRect().top,
                            );
                          const target = rangeButtons.indexOf(
                            event.currentTarget,
                          );
                          const elementAnchor =
                            conversationSelectionAnchorElement
                              ? rangeButtons.indexOf(
                                  conversationSelectionAnchorElement,
                                )
                              : -1;
                          const idAnchor = rangeButtons.findIndex(
                            (button) =>
                              button.dataset.sidebarSession ===
                              (conversationSelectionAnchor ??
                                (conversationView
                                  ? conversationView.getSnapshot().active?.id
                                  : activeId)),
                          );
                          const anchor =
                            elementAnchor >= 0
                              ? elementAnchor
                              : idAnchor >= 0
                                ? idAnchor
                                : target;
                          setSelected(
                            new Set(
                              rangeButtons
                                .slice(
                                  Math.min(anchor, target),
                                  Math.max(anchor, target) + 1,
                                )
                                .map(
                                  (button) =>
                                    button.dataset.sidebarSession as SessionId,
                                ),
                            ),
                          );
                          return;
                        }
                        if (event.ctrlKey || event.metaKey) {
                          setConversationSelectionAnchor(
                            item.id,
                            event.currentTarget,
                          );
                          toggle([item.id]);
                          return;
                        }
                        setConversationSelectionAnchor(
                          item.id,
                          event.currentTarget,
                        );
                        setSelected(new Set());
                        setConversationUnread([item.id], false);
                        if (
                          onAttention &&
                          (activity[item.id] === "waiting" ||
                            activity[item.id] === "approval")
                        )
                          onAttention(item.id);
                        else onSelect(item.id);
                      }}
                      menuItems={
                        selected.has(item.id) && selectedIds.length > 1
                          ? [
                              {
                                label: t(
                                  selectedIds.every(
                                    (id) =>
                                      (allItems ?? items).find(
                                        (entry) => entry.id === id,
                                      )?.pinned,
                                  )
                                    ? "conversations.unpin"
                                    : "conversations.pin",
                                ),
                                icon: Pin,
                                onSelect: () =>
                                  batch(
                                    selectedIds,
                                    selectedIds.every(
                                      (id) =>
                                        (allItems ?? items).find(
                                          (entry) => entry.id === id,
                                        )?.pinned,
                                    )
                                      ? "unpin"
                                      : "pin",
                                  ),
                              },
                              {
                                label: t(
                                  selectedIds.every((id) => unread.has(id))
                                    ? "conversations.markRead"
                                    : "conversations.markUnread",
                                ),
                                icon: Eye,
                                onSelect: () => {
                                  setConversationUnread(
                                    selectedIds,
                                    !selectedIds.every((id) => unread.has(id)),
                                  );
                                  setSelected(new Set());
                                },
                              },
                              {
                                label: t(
                                  archived
                                    ? "conversations.restore"
                                    : "conversations.archive",
                                ),
                                icon: Archive,
                                separatorBefore: true,
                                onSelect: () => batch(selectedIds, "archive"),
                              },
                              {
                                label: t("conversations.delete"),
                                icon: Trash2,
                                onSelect: () => batch(selectedIds, "delete"),
                              },
                            ]
                          : undefined
                      }
                      onAction={(action) => act(item, action)}
                    />
                  </div>
                ))}
              </section>
            ))}
            {hasMore && compact && (
              <button
                type="button"
                className="project-list-more"
                onClick={() => setLimit((value) => value + 10)}
              >
                {t("conversations.showMore")}
              </button>
            )}
            {hasMore && !compact && (
              <div
                ref={loadMoreRef}
                className="conversation-list-sentinel"
                aria-hidden="true"
              />
            )}
            {!groups.length && compact && !archived && !showHidden && !selecting && onNew && (
              <Button
                variant="ghost"
                className="project-new-conversation"
                disabled={busy}
                onClick={onNew}
              >
                <Plus size={14} aria-hidden="true" />
                {t("conversations.startInProject")}
              </Button>
            )}
            {!groups.length && (archived || (!flat && !compact)) && (
              <p className="conversation-empty">
                {t(
                  archived
                    ? "conversations.emptyArchive"
                    : "conversations.empty",
                )}
              </p>
            )}
            {error && (
              <p role="alert" className="run-error">
                {error}
              </p>
            )}
          </nav>
        </SidebarReveal>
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
