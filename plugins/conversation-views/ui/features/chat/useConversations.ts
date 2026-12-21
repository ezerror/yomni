import { scopedComposer as scopedComposerForPlatform } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { domainProjectId } from "../../app/project-scope";
import { recordWorkbenchTiming } from "../../app/timing";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type {
  ConversationWorkflowSnapshot as Conversation,
  ConversationWorkflowSummary as ConversationSummary,
} from "@yomni/contracts/conversation-workflow";
import { coalescedRefresh } from "./coalesced-refresh";
import { useTranslation } from "react-i18next";
import { reconcileConversation } from "./stable-messages";
import { prepareConversationMessages } from "./deferred-chat-content";
import { saveConversationModel } from "./conversation-model";
import { createConversationView } from "./conversation-view";
import {
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useComposerDrafts } from "@yomni/plugin-sdk/composer-ui";
import { deleteWithDraft } from "./delete-with-draft";
import { runApi } from "../../app/run-api";
import type { SendPreparation } from "./send-preparation";
import { confirmSubmittedStart, observeRunStart, RefusedStart, runStartErrorKey, UnconfirmedStart } from "./run-start-receipt";
import { conversationApi } from "../../app/conversation-api";
import type {
  ConversationExecutorRef,
  ConversationPatch,
  ModelSelection,
  SessionId,
} from "@yomni/contracts";

// A rejected refresh also tells run-stream-store to retain its terminal snapshot.
class ReportedRefreshFailure extends Error {}

type CatalogChange = { sessionId: SessionId; projectId?: string | undefined };
type CatalogPage = {
  scopes: readonly string[];
  items: readonly ConversationSummary[];
};

// The catalog is globally sorted. Keep the same per-project ordering as list().
function groupCatalog(scopes: readonly string[], rows: readonly ConversationSummary[]) {
  const groups = new Map(scopes.map((scope) =>
    [domainProjectId(scope), [] as ConversationSummary[]] as const,
  ));
  for (const row of rows)
    if (!row.delegationSource) groups.get(row.projectId)?.push(row);
  return [...groups.values()].flat();
}

export interface ConversationModeScope {
  readonly key: string;
  readonly executor?: ConversationExecutorRef | undefined;
  readonly createConversation?: (() => Promise<string>) | undefined;
}

/** Cached navigation can paint before starting a full transcript revalidation. */
function letSelectionPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== "function" || document.hidden)
    return Promise.resolve();
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      cancelAnimationFrame(frame);
      resolve();
    }, 100);
    const frame = requestAnimationFrame(() => {
      clearTimeout(deadline);
      setTimeout(resolve, 0);
    });
  });
}

function matchesSummary(conversation: Conversation, summary: ConversationSummary | undefined) {
  const run = conversation.run;
  return !!summary && conversation.recordRevision !== undefined &&
    (!run || ["completed", "failed", "cancelled"].includes(run.status)) &&
    run?.runId === summary.run?.runId && run?.updatedAt === summary.run?.updatedAt &&
    conversation.projectId === summary.projectId && conversation.updatedAt === summary.updatedAt &&
    !summary.deletedAt && !summary.archived && !summary.hidden;
}

/** Owns selection and draft lifecycle; persistence remains behind the desktop bridge. */
export function useConversations(
  projectId: string,
  listProjectIds?: readonly string[],
  mode?: ConversationModeScope,
  account = "",
  prepareSelection?: (id: SessionId, signal?: AbortSignal) => Promise<boolean> | undefined,
  routedSessionId?: string,
) {
  const { t } = useTranslation("core");
  const services = useApplicationServices();
  const platform = useApplicationPlatform();
  const scopedComposer = (projectId?: string, sessionId?: string) =>
    scopedComposerForPlatform(projectId, sessionId, platform);

  const refreshQueue = useRef(coalescedRefresh());
  const refreshActive = useRef(false);
  const catalogPage = useRef<CatalogPage | undefined>(undefined);
  const pendingChanges = useRef<CatalogChange[] | undefined>(undefined);
  const receiptChanges = useRef(new Set<(id: SessionId) => void>());
  const failedRead = useRef<SessionId | undefined>(undefined);
  const diagnose = (operation: string, cause: unknown, attempt = 1) => {
    void services.diagnostics?.failure(operation, cause, attempt);
  };
  const reportError = (cause: unknown) => {
    if (cause instanceof ReportedRefreshFailure || scopeRef.current !== selectionKey) return;
    diagnose("conversation.refresh", cause);
    setError(t("conversation.refreshFailed"));
  };
  const drafts = useComposerDrafts(account);
  const { moveNewComposerDraft, resetNewComposerDraft } = drafts;
  const modeKey = mode?.key;
  const selectionKey = modeKey
    ? `yomni:last-mode-conversation:${JSON.stringify([account, modeKey, projectId])}`
    : `yomni:last-conversation:${JSON.stringify([account, projectId])}`;
  const draftScope = modeKey ? `mode:${modeKey}` : projectId;
  const receiptWatches = useRef(new Set<AbortController>());
  const latestSubmission = useRef<string | undefined>(undefined);
  useEffect(() => {
    const watches = receiptWatches.current;
    return () => {
      for (const watch of watches) watch.abort(new UnconfirmedStart(t("conversation.startUnconfirmed")));
      watches.clear();
    };
  }, [selectionKey]);
  const [items, setItems] = useState<readonly ConversationSummary[]>([]);
  const view = useMemo(createConversationView, [selectionKey]);
  const [, updateWorkspace] = useState(0);
  const { active, generation: selectionGeneration } = view.getSnapshot();
  const publishView = (conversation: Conversation | null, bump = false, scoped = false) => {
    if (view.publish(conversation, bump, scoped) && !scoped)
      updateWorkspace((revision) => revision + 1);
  };
  const setActive = (conversation: Conversation | null) =>
    publishView(conversation);
  const [restoring, setRestoring] = useState(() => {
    try {
      return !!localStorage.getItem(selectionKey);
    } catch {
      return false;
    }
  });
  const [restoreTarget, setRestoreTarget] = useState<{
    key: string;
    id: SessionId;
  }>();
  const restoration = useRef<Promise<void> | undefined>(undefined);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const [error, setError] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const failedSelectionId = useRef<SessionId | undefined>(undefined);
  const [archived, setArchived] = useState(false);
  const cache = useRef(new Map<string, { conversation: Conversation; large: boolean }>());
  const openTabRead = useRef<{ id: SessionId } | undefined>(undefined);
  const environmentDraft = useRef<{
    version: number;
    request: Promise<Conversation | undefined>;
  } | undefined>(undefined);
  function remember(value: Conversation) {
    const large = value.messages.reduce(
      (n, m) => n + m.content.length + (m.thinking?.length ?? 0),
      0,
    ) >= 2_000_000;
    cache.current.delete(value.id);
    cache.current.set(value.id, { conversation: value, large });
    // The two retained views already hold their histories. Let them reuse the
    // same snapshots even when those conversations exceed the older cache cap.
    const recent = [...cache.current.entries()].reverse();
    for (const [id, entry] of recent.slice(2)) {
      if (entry.large) cache.current.delete(id);
    }
    if (cache.current.size > 6) cache.current.delete(recent.at(-1)![0]);
  }
  const activeRef = useRef<Conversation | null>(null);
  const adoptedDraft = useRef<SessionId | undefined>(undefined);
  const selectionVersion = useRef(0);
  const selecting = useRef<{ id: SessionId; version: number } | undefined>(undefined);
  const refreshVersion = useRef(0);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const scopeRef = useRef(selectionKey);
  scopeRef.current = selectionKey;
  const activeScope = useRef(selectionKey);
  const scopeSelections = useRef(new Map<string, SessionId | null>());
  useLayoutEffect(() => {
    if (
      activeScope.current !== selectionKey &&
      (activeRef.current || !restoration.current)
    )
      scopeSelections.current.set(
        activeScope.current,
        activeRef.current?.id ?? null,
      );
    activeScope.current = selectionKey;
    refreshVersion.current += 1;
    selectionVersion.current += 1;
    adoptedDraft.current = undefined;
    failedRead.current = undefined;
    setArchived(false);
    setError("");
    setSelectionError("");
    failedSelectionId.current = undefined;
    setDraftGeneration((value) => value + 1);
    const version = selectionVersion.current;
    let alive = true;
    let saved: string | null = null;
    try {
      saved = scopeSelections.current.has(selectionKey)
        ? (scopeSelections.current.get(selectionKey) ?? null)
        : localStorage.getItem(selectionKey);
    } catch {}
    // An explicit route will supply its own validated snapshot. Restoring the
    // project's previous selection first issues a competing transcript read.
    if (routedSessionId && !modeKey) saved = null;
    const cached = saved ? cache.current.get(saved)?.conversation : undefined;
    const restored =
      cached &&
      !cached.deletedAt &&
      !cached.archived &&
      cached.projectId === domainProjectId(projectId)
        ? cached
        : null;
    activeRef.current = restored;
    setActive(restored);
    setRestoring(Boolean(saved && !restored));
    setRestoreTarget(saved ? { key: selectionKey, id: saved as SessionId } : undefined);
    restoration.current = undefined;
    if (saved) {
      selecting.current = { id: saved as SessionId, version };
      const request = Promise.all([
        conversationApi.get(saved as SessionId),
        prepareConversationMessages(),
      ])
        .then(([conversation]) => {
          if (!alive || version !== selectionVersion.current) return;
          if (
            !conversation ||
            conversation.deletedAt ||
            conversation.archived ||
            conversation.projectId !== domainProjectId(projectId)
          ) {
            cache.current.delete(saved!);
            setRestoreTarget(undefined);
            activeRef.current = null;
            setActive(null);
            return;
          }
          const restored = reconcileConversation(activeRef.current, conversation);
          remember(restored);
          activeRef.current = restored;
          setActive(restored);
        })
        .catch((cause: unknown) => {
          if (!alive || version !== selectionVersion.current) return;
          diagnose("conversation.restore", cause);
          setRestoreTarget(undefined);
          failedSelectionId.current = saved as SessionId;
          setSelectionError(t("conversation.refreshFailed"));
        })
        .finally(() => {
          if (!alive || version !== selectionVersion.current) return;
          setRestoring(false);
          if (selecting.current?.version === version) selecting.current = undefined;
          if (restoration.current === request) restoration.current = undefined;
        });
      restoration.current = request;
    }
    return () => {
      alive = false;
    };
  }, [projectId, selectionKey, modeKey]);
  useEffect(() => {
    let savedId: string | undefined;
    let live = true;
    const persist = () => {
      const { active } = view.getSnapshot();
      if (
        !live ||
        !active?.messages.length ||
        savedId === active.id ||
        scopeRef.current !== selectionKey ||
        active.projectId !== domainProjectId(projectId)
      ) return;
      try {
        localStorage.setItem(selectionKey, active.id);
        savedId = active.id;
      } catch {}
    };
    persist();
    const stop = view.subscribe(() => queueMicrotask(persist));
    return () => {
      live = false;
      stop();
    };
  }, [projectId, selectionKey, view]);
  const refreshOnce = useCallback(async (readActive: boolean, changes: CatalogChange[]) => {
    const request = ++refreshVersion.current;
    const id = readActive ? activeRef.current?.id : undefined;
    const version = selectionVersion.current;
    const current = () =>
      request === refreshVersion.current &&
      projectRef.current === projectId &&
      scopeRef.current === selectionKey;
    // Only retry a read. A run or queued message may already have been accepted.
    async function read<T>(operation: string, fetch: () => Promise<T>) {
      try {
        return await fetch();
      } catch (cause) {
        if (!current()) throw cause;
        diagnose(operation, cause);
        if ((cause as Error | undefined)?.name === "AbortError") throw cause;
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!current()) throw cause;
        try {
          return await fetch();
        } catch (second) {
          if (current()) diagnose(operation, second, 2);
          throw second;
        }
      }
    }
    const list = (project?: string) =>
      read("conversation.list", () => conversationApi.list(project));
    const loadCatalog = async () => {
      if (!listProjectIds || listProjectIds.length === 1) {
        const rows = await list(listProjectIds?.[0] ?? projectId);
        return rows.filter((item) => !item.delegationSource);
      }
      if (!listProjectIds.length) return [];
      const page = catalogPage.current;
      if (changes.length && page?.scopes === listProjectIds) {
        const project = changes[0]!.projectId;
        const changedIds = new Set(changes.map((item) => item.sessionId));
        const moved = page.items.some((item) =>
          item.projectId !== project && changedIds.has(item.id),
        );
        if (!moved && changes.every((item) => item.projectId === project)) {
          const scope = listProjectIds.find((key) => domainProjectId(key) === project);
          if (scope) {
            const updated = await list(scope);
            return groupCatalog(listProjectIds, [
              ...page.items.filter((item) => item.projectId !== project),
              ...updated,
            ]);
          }
        }
      }
      // Every separate project list also reads the entire run-state store.
      return groupCatalog(listProjectIds, await read("conversation.catalog", conversationApi.catalog));
    };
    const [catalog, detail] = await Promise.allSettled([
      loadCatalog(),
      id ? read("conversation.detail", () => conversationApi.get(id)) : Promise.resolve(null),
    ]);
    // Superseded or failed reads cannot be a base for incremental updates.
    catalogPage.current = undefined;
    if (!current()) return;
    if (catalog.status === "fulfilled") {
      const items = catalog.value;
      if (listProjectIds) catalogPage.current = { scopes: listProjectIds, items };
      setItems(items);
    }
    if (id && selectionVersion.current === version && activeRef.current?.id === id) {
      if (detail.status === "fulfilled") {
        failedRead.current = undefined;
        const next = detail.value && reconcileConversation(activeRef.current, detail.value);
        if (next) remember(next);
        activeRef.current = next;
        setActive(next);
      } else {
        failedRead.current = id;
      }
    }
    // A list-only refresh cannot clear an unresolved transcript failure.
    const failed = catalog.status === "rejected" ||
      (failedRead.current && failedRead.current === activeRef.current?.id);
    setError(failed ? t("conversation.refreshFailed") : "");
    if (failedRead.current && failedRead.current === activeRef.current?.id)
      throw new ReportedRefreshFailure(t("conversation.refreshFailed"));
  }, [projectId, listProjectIds, modeKey, selectionKey]);
  const scheduleRefresh = useCallback(
    (readActive: boolean, changes?: CatalogChange[]) => {
      refreshActive.current ||= readActive;
      // A full refresh wins over incremental requests sharing this queue slot.
      if (!changes) pendingChanges.current = undefined;
      else pendingChanges.current?.push(...changes);
      return refreshQueue.current(() => {
        const read = refreshActive.current;
        refreshActive.current = false;
        const batch = pendingChanges.current;
        pendingChanges.current = [];
        return refreshOnce(read, batch ?? []);
      });
    },
    [refreshOnce],
  );
  const refresh = useCallback(() => scheduleRefresh(true), [scheduleRefresh]);
  useEffect(() => {
    void scheduleRefresh(false).catch((cause: unknown) => reportError(cause));
  }, [scheduleRefresh]);

  useEffect(() => {
    const changed = () => {
      void refresh().catch((cause: unknown) => reportError(cause));
    };
    window.addEventListener("yomni.conversations-changed", changed);
    return () =>
      window.removeEventListener("yomni.conversations-changed", changed);
  }, [refresh]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let changedActiveId: SessionId | undefined;
    const changes = new Map<SessionId, CatalogChange>();
    const stop = services.conversations.onChanged((change) => {
      if (
        change.projectId !== domainProjectId(projectId) &&
        !listProjectIds?.some(
          (scope) => domainProjectId(scope) === change.projectId,
        )
      )
        return;
      cache.current.delete(change.sessionId);
      if (change.deleted) {
        // Evict the retained editor before its controls request another view.
        // A catalog read that began earlier must not republish the deleted row.
        refreshVersion.current += 1;
        setItems(previous => previous.some(item => item.id === change.sessionId)
          ? previous.filter(item => item.id !== change.sessionId)
          : previous);
        const pending = selecting.current;
        if (pending?.id === change.sessionId && pending.version === selectionVersion.current) {
          selectionVersion.current += 1;
          selecting.current = undefined;
          restoration.current = undefined;
          view.cancelPreparation();
          setRestoreTarget(undefined);
          setRestoring(false);
        }
      }
      changes.set(change.sessionId, change);
      if (openTabRead.current?.id === change.sessionId) openTabRead.current = undefined;
      if (activeRef.current?.id === change.sessionId) {
        if (change.deleted) {
          activeRef.current = null;
          setActive(null);
        } else changedActiveId = change.sessionId;
      }
      // Runs can save many times per second; refresh the durable view in batches.
      if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          const readActive = changedActiveId !== undefined &&
            activeRef.current?.id === changedActiveId;
          changedActiveId = undefined;
          const batch = [...changes.values()];
          changes.clear();
          for (const listener of receiptChanges.current)
            for (const change of batch) listener(change.sessionId);
          void scheduleRefresh(readActive, batch).catch((cause: unknown) => reportError(cause));
        }, 100);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [projectId, listProjectIds, modeKey, scheduleRefresh]);

  function newDraft(targetProjectId = projectId, preserveInput = false): void {
    restoration.current = undefined;
    setRestoring(false);
    adoptedDraft.current = undefined;
    const targetSelectionKey = modeKey
      ? selectionKey
      : `yomni:last-conversation:${JSON.stringify([account, targetProjectId])}`;
    scopeSelections.current.set(targetSelectionKey, null);
    try {
      localStorage.removeItem(targetSelectionKey);
    } catch {}
    if (!preserveInput)
      resetNewComposerDraft(modeKey ? draftScope : targetProjectId);
    setArchived(false);
    selectionVersion.current += 1;
    activeRef.current = null;
    setActive(null);
    setError("");
    setSelectionError("");
    failedSelectionId.current = undefined;
    setDraftGeneration((value) => value + 1);
  }
  async function update(
    id: SessionId,
    patch: ConversationPatch,
  ): Promise<void> {
    await conversationApi.update(id, patch);
    if (patch.archived !== undefined && activeRef.current?.id === id) {
      selectionVersion.current += 1;
      activeRef.current = null;
      setActive(null);
      setDraftGeneration((value) => value + 1);
    }
    await refresh();
  }
  async function remove(
    id: SessionId,
    forgetDerivedData = false,
  ): Promise<void> {
    const ownerProjectId =
      items.find((item) => item.id === id)?.projectId ?? projectId;
    await deleteWithDraft(
      account,
      modeKey ? draftScope : ownerProjectId,
      id,
      () => conversationApi.delete(id, forgetDerivedData),
      diagnose,
    );
    cache.current.delete(id);
    if (activeRef.current?.id === id) {
      selectionVersion.current += 1;
      activeRef.current = null;
      setActive(null);
      setDraftGeneration((value) => value + 1);
    }
    await refresh().catch(reportError);
  }
  async function select(
    id: SessionId,
    signal?: AbortSignal,
    adoptDraft = false,
    loaded?: Conversation,
    keepWorkspace = false,
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    view.cancelPreparation();
    const retrying = failedSelectionId.current === id;
    if (selectionError) setSelectionError("");
    failedSelectionId.current = undefined;
    if (!retrying && activeRef.current?.id === id) {
      selectionVersion.current += 1;
      if (restoring) setRestoring(false);
      publishView(activeRef.current, true, keepWorkspace);
      return true;
    }
    const version = ++selectionVersion.current;
    refreshVersion.current += 1;
    const cachedEntry = cache.current.get(id);
    const cached = cachedEntry?.conversation;
    const stageSelection = keepWorkspace && view.canPrepare();
    const summary = keepWorkspace ? items.find((item) => item.id === id) : undefined;
    const reusable = !retrying && !signal && !loaded && cached && matchesSummary(cached, summary)
      ? cached : undefined;
    const preparation = stageSelection ? undefined : prepareSelection?.(id, signal);
    const showCached = !!cached && !preparation && (!stageSelection || (view.isReady(cached) && !view.pendingDock(id)));
    // Staging keeps the existing editor (including a draft) on screen.
    const showRestore = !stageSelection && !cached && !activeRef.current;
    const scoped = keepWorkspace && showCached && !restoring;
    if (!scoped) setRestoring(showRestore);
    if (showCached) {
      if (cachedEntry) {
        cache.current.delete(id);
        cache.current.set(id, cachedEntry);
      }
      activeRef.current = cached;
      publishView(cached, true, scoped);
      // Catalog changes invalidate the retained transcript, including writes
      // from background runs. A matching settled tab can reuse its snapshot.
      if (scoped && reusable) return true;
    }
    selecting.current = { id, version };
    const releaseEditor = stageSelection && !showCached && !loaded && !reusable && summary &&
      !summary.deletedAt && summary.projectId === domainProjectId(projectId)
      ? view.openEditor(id)
      : undefined;
    const completeSelection = async () => {
      try {
        if (showCached && loaded?.id !== id) {
          await letSelectionPaint();
          if (
            signal?.aborted ||
            version !== selectionVersion.current ||
            scopeRef.current !== selectionKey
          )
            return false;
        }
        let [conversation, , prepared] = await Promise.all([
          loaded?.id === id
            ? loaded
            : reusable ?? conversationApi.get(id, signal),
          prepareConversationMessages(),
          preparation,
        ]);
        if (
          signal?.aborted ||
          version !== selectionVersion.current ||
          scopeRef.current !== selectionKey
        )
          return false;
        if (prepared === false)
          throw new Error("Conversation editor could not be prepared");
        if (!conversation) {
          cache.current.delete(id);
          throw new Error("Conversation unavailable");
        }
        conversation = reconcileConversation(
          activeRef.current?.id === conversation.id ? activeRef.current : cached ?? view.getPreparedChat(id),
          conversation,
        );
        if (stageSelection && !showCached) {
          await view.prepare(conversation, signal);
          // Read and render the dock concurrently. Only join already admitted
          // restore work. A broken plugin cannot hold navigation indefinitely.
          const dock = view.pendingDock(id);
          if (dock) await new Promise<void>(resolve => {
            const finish = () => {
              clearTimeout(timer);
              signal?.removeEventListener("abort", finish);
              resolve();
            };
            const timer = setTimeout(finish, 1200);
            signal?.addEventListener("abort", finish, { once: true });
            void dock.then(finish, finish);
          });
          if (
            signal?.aborted ||
            version !== selectionVersion.current ||
            scopeRef.current !== selectionKey
          ) return false;
        }
        remember(conversation);
        if (adoptDraft && !activeRef.current) adoptedDraft.current = id;
        activeRef.current = conversation;
        const current = view.getSnapshot().active;
        if (
          !showCached ||
          current?.updatedAt !== conversation.updatedAt ||
          current.recordRevision !== conversation.recordRevision ||
          current.runRevision !== conversation.runRevision ||
          current.id !== conversation.id
        ) publishView(conversation, !showCached, keepWorkspace && !restoring);
        failedRead.current = undefined;
        if (!scoped || error) setError("");
        return true;
      } catch (cause) {
        if (
          signal?.aborted ||
          version !== selectionVersion.current ||
          scopeRef.current !== selectionKey
        )
          return false;
        diagnose("conversation.select", cause);
        failedSelectionId.current = id;
        setSelectionError(t("conversation.refreshFailed"));
        return false;
      } finally {
        releaseEditor?.();
        if (selecting.current?.version === version) selecting.current = undefined;
        if (
          !scoped &&
          version === selectionVersion.current &&
          scopeRef.current === selectionKey
        )
          setRestoring(false);
      }
    };
    if (showCached && !signal && !loaded) {
      void completeSelection();
      return true;
    }
    return completeSelection();
  }
  async function prefetchOpenTab(id: SessionId, signal: AbortSignal) {
    const current = activeRef.current;
    if (restoring || selecting.current || current?.id === id ||
        (current && !view.isReady(current)) || view.getStage()) return;
    const summary = items.find((item) => item.id === id);
    if (!summary || summary.projectId !== domainProjectId(projectId) ||
        summary.archived || summary.deletedAt || summary.hidden) return;
    const version = selectionVersion.current;
    const revision = refreshVersion.current;
    const cached = cache.current.get(id)?.conversation;
    if (cached && matchesSummary(cached, summary)) return cached;
    const read = { id };
    openTabRead.current = read;
    const conversation = await conversationApi.get(id, signal);
    if (openTabRead.current !== read) return;
    openTabRead.current = undefined;
    if (!conversation || !matchesSummary(conversation, summary) || signal.aborted ||
        version !== selectionVersion.current || revision !== refreshVersion.current ||
        scopeRef.current !== selectionKey || view.getStage()) return;
    remember(conversation);
    return conversation;
  }
  async function createDraft(
    hidden = false,
    launchAgentId?: string,
  ): Promise<Conversation> {
    if (mode?.createConversation) {
      const id = await mode.createConversation();
      const conversation = await conversationApi.get(id as SessionId);
      if (!conversation) throw new Error(t("conversation.refreshFailed"));
      return conversation;
    }
    if (!mode && !domainProjectId(projectId)) throw new Error(t("project.choose"));
    return conversationApi.create(
      projectId,
      hidden || launchAgentId
        ? { ...(hidden ? { hidden: true } : {}), ...(launchAgentId ? { launchAgentId } : {}) }
        : undefined,
    );
  }
  async function openTabDraft(
    model?: ModelSelection,
    launchAgentId?: string,
  ): Promise<Conversation | undefined> {
    const version = selectionVersion.current;
    const draft = await createDraft(false, launchAgentId);
    if (
      version !== selectionVersion.current ||
      scopeRef.current !== selectionKey
    )
      return;
    selectionVersion.current += 1;
    refreshVersion.current += 1;
    restoration.current = undefined;
    adoptedDraft.current = undefined;
    failedSelectionId.current = undefined;
    if (model) saveConversationModel(draft, model);
    remember(draft);
    activeRef.current = draft;
    setActive(draft);
    setRestoring(false);
    setError("");
    setSelectionError("");
    setArchived(false);
    setDraftGeneration((value) => value + 1);
    return draft;
  }
  function preparedEnvironmentDraft(version: number) {
    const prepared = environmentDraft.current;
    return prepared?.version === version
      ? prepared.request.catch(() => undefined)
      : undefined;
  }
  async function prepareEnvironmentSession(adopt = false): Promise<string | undefined> {
    if (mode?.createConversation || !domainProjectId(projectId)) return;
    const version = selectionVersion.current;
    const current = () =>
      version === selectionVersion.current &&
      scopeRef.current === selectionKey &&
      projectRef.current === projectId &&
      !failedSelectionId.current;
    if (!current()) return;
    if (activeRef.current) return activeRef.current.id;
    if (environmentDraft.current?.version !== version) {
      const request = (async () => {
        if (restoration.current) await restoration.current;
        if (!current()) return;
        if (activeRef.current) return activeRef.current;
        // A submit provider owns its own startup and may choose another session.
        const inputs = await scopedComposer(projectId).list();
        if (!current() || inputs.some((item) => item.handlesSubmit)) return;
        return activeRef.current ?? (await createDraft());
      })();
      environmentDraft.current = { version, request };
    }
    const draft = await environmentDraft.current.request;
    if (!draft || !current()) return;
    if (adopt && !activeRef.current) await ensureSession();
    return current() ? draft.id : undefined;
  }
  async function send(
    content: string,
    selection: ModelSelection,
    attachmentIds: readonly string[] = [],
    contextMode?: import("@yomni/contracts").StartRunInput["contextMode"],
    contextInput?: string,
    draftBinding?: import("@yomni/contracts").NativeComposerDraftBinding,
    executionMode: import("@yomni/contracts").StartRunInput["executionMode"] = "default",
    hidden = false,
    workspace?: {
      path?: string | undefined;
      guard?: "ask" | "allow" | undefined;
    },
    executorDefault?: ConversationExecutorRef,
    turnExecutor?: ConversationExecutorRef,
    preparation?: SendPreparation,
  ): Promise<{ sessionId: string; runId: string }> {
    const prepare = <T>(request: Promise<T>) => preparation?.wait(request) ?? request;
    const restoringVersion = selectionVersion.current;
    if (!activeRef.current && restoration.current) await prepare(restoration.current);
    if (
      restoringVersion !== selectionVersion.current ||
      scopeRef.current !== selectionKey ||
      failedSelectionId.current
    )
      throw new Error(t("conversation.refreshFailed"));
    if (!activeRef.current && !mode && !domainProjectId(projectId))
      throw new Error(t("project.choose"));
    const traceId = crypto.randomUUID();
    if (preparation) latestSubmission.current = traceId;
    let stageAt = performance.now();
    const stage = (phase: string, sessionId?: string) => {
      void recordWorkbenchTiming({
        phase,
        traceId,
        ...(sessionId ? { sessionId } : {}),
        elapsedMs: Math.round(performance.now() - stageAt),
      }).catch(() => {});
      stageAt = performance.now();
    };
    stage("renderer.dispatch");
    const version = selectionVersion.current;
    const prepared =
      !hidden && !draftBinding && !activeRef.current
        ? preparedEnvironmentDraft(version)
        : undefined;
    const reservedDraft = prepared ? await prepare(prepared) : undefined;
    const checkTarget = () => {
      if (
        version !== selectionVersion.current ||
        scopeRef.current !== selectionKey ||
        projectRef.current !== projectId
      ) throw new Error(t("conversation.refreshFailed"));
    };
    checkTarget();
    // create() allocates an unsaved draft. RunService persists the first user message.
    const startsFromNewDraft = !activeRef.current;
    const newSession =
      !activeRef.current ||
      (!activeRef.current.messages.length &&
        !activeRef.current.scheduledSource);
    // Legacy drafts may still contain a hidden role. Only explicit workspace bindings apply.
    const executor = executorDefault ?? mode?.executor;
    if (
      newSession &&
      !turnExecutor &&
      !executor &&
      !hidden &&
      !draftBinding &&
      !reservedDraft &&
      executionMode === "default"
    ) {
      const handlers = (
        await prepare(scopedComposer(projectId).list().catch(() => []))
      ).filter((item) => item.handlesSubmit);
      checkTarget();
      stage("renderer.composer.list");
      for (const handler of handlers) {
        checkTarget();
        preparation?.forward();
        const receipt = await scopedComposer(projectId).call({
          id: handler.id,
          operation: "submit",
          request: {
            locale: document.documentElement.lang || "zh-CN",
            query: content,
            selection,
            attachmentIds,
            ...(contextMode ? { contextMode } : {}),
            ...(contextInput !== undefined ? { contextInput } : {}),
          },
        });
        stage("renderer.composer.call");
        if (!receipt) continue;
        if (!("sessionId" in receipt))
          throw new Error("Invalid submission receipt");
        try {
          saveConversationModel(
            { projectId, id: receipt.sessionId } as Conversation,
            selection,
          );
        } catch (cause) {
          diagnose("conversation.model-preference", cause);
        }
        // Submission is accepted; failed refreshes must never cause duplicate sends.
        if (
          version === selectionVersion.current &&
          scopeRef.current === selectionKey &&
          projectRef.current === projectId
        ) {
          moveNewComposerDraft(draftScope, receipt.sessionId);
          await select(receipt.sessionId as SessionId, undefined, true).catch(
            (cause: unknown) => reportError(cause),
          );
        }
        await refresh().catch((cause: unknown) => reportError(cause));
        return receipt;
      }
    }
    const target =
      activeRef.current ?? reservedDraft ?? (await prepare(createDraft(hidden)));
    checkTarget();
    stage("renderer.session.create", target.id);
    preparation?.forward();
    const starting = runApi.start(
      {
        projectId: target.projectId,
        sessionId: target.id,
        ...(!draftBinding ? { submissionId: traceId } : {}),
        content,
        ...(executor ? { executor } : {}),
        ...(turnExecutor ? { turnExecutor } : {}),
        selection,
        attachmentIds,
        ...(contextMode ? { contextMode } : {}),
        ...(contextInput !== undefined ? { contextInput } : {}),
        executionMode,
        ...(workspace?.path ? { workspacePath: workspace.path } : {}),
        ...(workspace?.guard ? { workspaceGuard: workspace.guard } : {}),
      },
      draftBinding,
    );
    const watch = preparation && !draftBinding ? new AbortController() : undefined;
    const warning = t("conversation.startUnconfirmed");
    if (watch) receiptWatches.current.add(watch);
    const confirmed = draftBinding
      ? starting
      : observeRunStart(starting, {
          view,
          runs: services.runs,
          target,
          submissionId: traceId,
          changes: receiptChanges.current,
          ...(watch ? { signal: watch.signal, waitForActivation: true } : {}),
          lookupFailed(error) {
            void services.diagnostics?.failure("conversation.start.lookup", error, 1, target.id);
          },
          recovered() {
            void services.diagnostics?.record({
              operation: "conversation.start.receipt.recovered",
              level: "warn",
            }, target.id);
          },
          rejected(cause) {
            const key = runStartErrorKey(cause);
            const unknown = key === "conversation.startUnconfirmed";
            void services.diagnostics?.failure(
              unknown ? "conversation.start.unconfirmed" : "conversation.start.refused",
              cause, 1, target.id,
            );
            if (!watch) return new Error(t(key));
            return unknown ? new UnconfirmedStart(warning) : new RefusedStart(t(key));
          },
        });
    let overdue = false;
    const accepted = confirmed.then(async (started) => {
      stage("renderer.run.start", target.id);
      if (overdue) void services.diagnostics?.record({
        operation: "conversation.start.receipt.late", level: "info",
      }, target.id);
      const current = version === selectionVersion.current &&
        scopeRef.current === selectionKey && projectRef.current === projectId &&
        (!watch || latestSubmission.current === traceId);
      if (current || !overdue) {
        try {
          saveConversationModel(target, selection);
        } catch (cause) {
          diagnose("conversation.model-preference", cause);
        }
      }
      if (current) {
        if (startsFromNewDraft)
          moveNewComposerDraft(draftScope, target.id);
        if (activeRef.current?.id !== target.id) {
          if (!activeRef.current) adoptedDraft.current = target.id;
          activeRef.current = target;
          setActive(target);
        }
      }
      // An exact receipt releases the composer even if refreshing the
      // catalog is slow. A late first turn must not select over a newer one.
      const updated = refresh().catch((cause: unknown) => reportError(cause));
      if (!watch) await updated;
      return { sessionId: target.id, runId: started.runId };
    });
    if (!watch) return accepted;
    return confirmSubmittedStart(
      accepted.finally(() => receiptWatches.current.delete(watch)),
      warning,
      () => {
        overdue = true;
        void services.diagnostics?.record({
          operation: "conversation.start.receipt.timeout", level: "warn",
        }, target.id);
      },
    );
  }
  async function ensureSession(): Promise<void> {
    const restoringVersion = selectionVersion.current;
    if (!activeRef.current && restoration.current) await restoration.current;
    if (
      restoringVersion !== selectionVersion.current ||
      scopeRef.current !== selectionKey ||
      failedSelectionId.current
    )
      throw new Error(t("conversation.refreshFailed"));
    if (activeRef.current) return;
    const version = selectionVersion.current;
    const draft =
      (await preparedEnvironmentDraft(version)) ?? (await createDraft());
    if (
      version !== selectionVersion.current ||
      scopeRef.current !== selectionKey ||
      projectRef.current !== projectId
    )
      return;
    if (activeRef.current) return;
    moveNewComposerDraft(draftScope, draft.id);
    adoptedDraft.current = draft.id;
    remember(draft);
    activeRef.current = draft;
    setActive(draft);
  }
  return {
    prefetchOpenTab,
    fork: async (
      messageId: string,
      selection: ModelSelection,
      editContent?: string,
      resumeEdited = false,
    ) => {
      const source = activeRef.current;
      if (!source) throw new Error("Conversation unavailable");
      const version = selectionVersion.current;
      const branch = await services.conversations.fork(
        source.id,
        domainProjectId(source.projectId),
        messageId,
        editContent,
      );
      saveConversationModel(branch, selection);
      if (projectRef.current !== projectId || scopeRef.current !== selectionKey)
        return;
      await refresh();
      if (version === selectionVersion.current) await select(branch.id);
      if (editContent !== undefined && resumeEdited) {
        try {
          await runApi.retryQueued({
            sessionId: branch.id,
            projectId: branch.projectId,
            selection,
          });
        } finally {
          await refresh();
        }
      }
      return projectRef.current === projectId &&
        activeRef.current?.id === branch.id
        ? branch.id
        : undefined;
    },
    ensureSession,
    prepareEnvironmentSession,
    items,
    archived,
    setArchived,
    update,
    remove,
    active,
    view,
    restoring: restoring || activeScope.current !== selectionKey,
    restoredSessionId:
      restoreTarget?.key === selectionKey ? restoreTarget.id : undefined,
    adoptedDraftSessionId:
      active?.id === adoptedDraft.current ? active?.id : undefined,
    draftGeneration,
    selectionGeneration,
    error: selectionError || error,
    retryRefresh: () =>
      failedSelectionId.current
        ? select(failedSelectionId.current)
        : refresh().catch(reportError),
    refresh,
    newDraft,
    openTabDraft,
    select,
    send,
  };
}
