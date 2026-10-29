import { coalescedRefresh } from "./coalesced-refresh";
import { useTranslation } from "react-i18next";
import { useWorkspaceAccount } from "../accounts/AccountGate";
import { reconcileMessages } from "./stable-messages";
import { saveConversationModel } from "./conversation-model";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  moveNewComposerDraft,
  removeComposerDraft,
  resetNewComposerDraft,
  readComposerDraft,
  composerDraftKey,
} from "../../app/composer-draft-store";
import { runApi } from "../../app/run-api";
import { conversationApi } from "../../app/conversation-api";
import { unwrapHostResult } from "@anypal/contracts";
import {
  assistantComposerScope,
  conversationMatchesMode,
} from "../assistants/conversation-mode";
import type {
  AssistantSummary,
  Conversation,
  ConversationPatch,
  ConversationSummary,
  ModelSelection,
  SessionId,
} from "@anypal/contracts";

/** Owns selection and draft lifecycle; persistence remains behind the desktop bridge. */
export function useConversations(
  projectId: string,
  listProjectIds?: readonly string[],
  assistant?: AssistantSummary,
) {
  const { t } = useTranslation("core");
  const refreshQueue = useRef(coalescedRefresh());
  const reportError = (cause: unknown) => {
    console.warn("Conversation refresh or selection failed", cause);
    setError(t("conversation.refreshFailed"));
  };
  const account = useWorkspaceAccount();
  const assistantId = assistant?.id;
  const selectionKey = assistantId
    ? `pal:last-assistant-conversation:${JSON.stringify([account, assistantId])}`
    : `pal:last-conversation:${JSON.stringify([account, projectId])}`;
  const draftScope = assistantComposerScope(projectId, assistantId);
  const [items, setItems] = useState<readonly ConversationSummary[]>([]);
  const [active, setActive] = useState<Conversation | null>(null);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const [selectionGeneration, setSelectionGeneration] = useState(0);
  const [error, setError] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const failedSelectionId = useRef<SessionId | undefined>(undefined);
  const [archived, setArchived] = useState(false);
  const cache = useRef(new Map<string, Conversation>());
  function remember(value: Conversation) {
    cache.current.delete(value.id);
    if (
      value.messages.reduce(
        (n, m) => n + m.content.length + (m.thinking?.length ?? 0),
        0,
      ) < 2_000_000
    )
      cache.current.set(value.id, value);
    while (cache.current.size > 6)
      cache.current.delete(cache.current.keys().next().value!);
  }
  const activeRef = useRef<Conversation | null>(null);
  const selectionVersion = useRef(0);
  const refreshVersion = useRef(0);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const scopeRef = useRef(selectionKey);
  scopeRef.current = selectionKey;
  const pendingAssistantDraft = useRef<
    | {
        key: string;
        promise: Promise<Conversation>;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    refreshVersion.current += 1;
    selectionVersion.current += 1;
    activeRef.current = null;
    setActive(null);
    setArchived(false);
    setError("");
    setSelectionError("");
    failedSelectionId.current = undefined;
    setDraftGeneration((value) => value + 1);
    const version = selectionVersion.current;
    let alive = true;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(selectionKey);
    } catch {}
    if (saved)
      void conversationApi
        .get(saved as SessionId)
        .then((conversation) => {
          if (
            !alive ||
            version !== selectionVersion.current ||
            !conversation ||
            conversation.deletedAt ||
            conversation.archived ||
            !conversationMatchesMode(conversation, assistantId) ||
            (!assistantId && conversation.projectId !== projectId)
          )
            return;
          remember(conversation);
          activeRef.current = conversation;
          setActive(conversation);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [projectId, selectionKey, assistantId]);
  useEffect(() => {
    if (
      !active ||
      !conversationMatchesMode(active, assistantId) ||
      (!assistantId && active.projectId !== projectId) ||
      !active.messages.length
    )
      return;
    try {
      localStorage.setItem(selectionKey, active.id);
    } catch {}
  }, [
    projectId,
    selectionKey,
    assistantId,
    active?.id,
    active?.messages.length,
  ]);
  const refreshOnce = useCallback(async () => {
    const request = ++refreshVersion.current;
    const id = activeRef.current?.id;
    const version = selectionVersion.current;
    let [list, conversation] = await Promise.all([
      assistantId
        ? window.pal.assistants
            .conversations(assistantId)
            .then(unwrapHostResult)
        : listProjectIds
          ? Promise.all(
              listProjectIds.map((id) => conversationApi.list(id)),
            ).then((lists) => lists.flat())
          : conversationApi.list(projectId),
      id ? conversationApi.get(id) : Promise.resolve(null),
    ]);
    if (
      request !== refreshVersion.current ||
      projectRef.current !== projectId ||
      scopeRef.current !== selectionKey
    )
      return;
    setError("");
    setItems(
      list.filter(
        (item) =>
          !item.delegationSource && conversationMatchesMode(item, assistantId),
      ),
    );
    if (
      conversation &&
      conversationMatchesMode(conversation, assistantId) &&
      selectionVersion.current === version
    ) {
      conversation = {
        ...conversation,
        messages: reconcileMessages(
          activeRef.current?.id === conversation.id
            ? activeRef.current.messages
            : [],
          conversation.messages,
        ),
      };
      remember(conversation);
      activeRef.current = conversation;
      setActive(conversation);
    } else if (
      id &&
      selectionVersion.current === version &&
      (!conversation || !conversationMatchesMode(conversation, assistantId))
    ) {
      activeRef.current = null;
      setActive(null);
    }
  }, [projectId, listProjectIds, assistantId, selectionKey]);
  const refresh = useCallback(
    () => refreshQueue.current(refreshOnce),
    [refreshOnce],
  );
  useEffect(() => {
    void refresh().catch((cause: unknown) => reportError(cause));
  }, [refresh]);

  useEffect(() => {
    const changed = () => {
      void refresh().catch((cause: unknown) => reportError(cause));
    };
    window.addEventListener("pal.conversations-changed", changed);
    return () =>
      window.removeEventListener("pal.conversations-changed", changed);
  }, [refresh]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = window.pal.conversations.onChanged((change) => {
      if (
        !assistantId &&
        change.projectId !== projectId &&
        !listProjectIds?.includes(change.projectId)
      )
        return;
      cache.current.delete(change.sessionId);
      if (change.deleted && activeRef.current?.id === change.sessionId) {
        activeRef.current = null;
        setActive(null);
      }
      // Runs can save many times per second; refresh the durable view in batches.
      if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          void refresh().catch((cause: unknown) => reportError(cause));
        }, 100);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [projectId, listProjectIds, assistantId, refresh]);

  function newDraft(targetProjectId = projectId): void {
    try {
      localStorage.removeItem(
        assistantId
          ? selectionKey
          : `pal:last-conversation:${JSON.stringify([account, targetProjectId])}`,
      );
    } catch {}
    resetNewComposerDraft(assistantId ? draftScope : targetProjectId);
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
    await conversationApi.delete(id, forgetDerivedData);
    cache.current.delete(id);
    removeComposerDraft(
      assistantComposerScope(ownerProjectId, assistantId),
      id,
    );
    if (
      activeRef.current?.id === id &&
      conversationMatchesMode(activeRef.current, assistantId)
    ) {
      selectionVersion.current += 1;
      activeRef.current = null;
      setActive(null);
      setDraftGeneration((value) => value + 1);
    }
    await refresh();
  }
  async function select(id: SessionId): Promise<void> {
    const retrying = failedSelectionId.current === id;
    setSelectionError("");
    failedSelectionId.current = undefined;
    if (
      !retrying &&
      activeRef.current?.id === id &&
      conversationMatchesMode(activeRef.current, assistantId)
    ) {
      setSelectionGeneration((value) => value + 1);
      return;
    }
    const version = ++selectionVersion.current;
    const cached = cache.current.get(id);
    if (cached && conversationMatchesMode(cached, assistantId)) {
      activeRef.current = cached;
      setActive(cached);
    }
    try {
      let conversation = await conversationApi.get(id);
      if (
        version !== selectionVersion.current ||
        scopeRef.current !== selectionKey
      )
        return;
      if (
        !conversation ||
        !conversationMatchesMode(conversation, assistantId)
      ) {
        cache.current.delete(id);
        throw new Error("Conversation unavailable");
      }
      conversation = {
        ...conversation,
        messages: reconcileMessages(
          activeRef.current?.id === conversation.id
            ? activeRef.current.messages
            : [],
          conversation.messages,
        ),
      };
      remember(conversation);
      activeRef.current = conversation;
      setActive((current) =>
        current?.updatedAt === conversation.updatedAt &&
        current.id === conversation.id
          ? current
          : conversation,
      );
      setError("");
      setSelectionGeneration((value) => value + 1);
    } catch (cause) {
      if (
        version !== selectionVersion.current ||
        scopeRef.current !== selectionKey
      )
        return;
      console.warn("Conversation selection failed", cause);
      failedSelectionId.current = id;
      setSelectionError(t("conversation.refreshFailed"));
    }
  }
  function createDraft(hidden = false): Promise<Conversation> {
    if (!assistantId)
      return conversationApi.create(
        projectId,
        hidden ? { hidden: true } : undefined,
      );
    const key = JSON.stringify([
      selectionKey,
      projectId,
      selectionVersion.current,
    ]);
    if (pendingAssistantDraft.current?.key === key)
      return pendingAssistantDraft.current.promise;
    const promise = window.pal.assistants
      .open(assistantId, {
        fresh: true,
        ...(projectId !== "independent" ? { projectId } : {}),
      })
      .then(unwrapHostResult)
      .catch((cause: unknown) => {
        if (pendingAssistantDraft.current?.promise === promise)
          pendingAssistantDraft.current = undefined;
        throw cause;
      });
    pendingAssistantDraft.current = { key, promise };
    return promise;
  }
  async function send(
    content: string,
    selection: ModelSelection,
    attachmentIds: readonly string[] = [],
    contextMode?: import("@anypal/contracts").StartRunInput["contextMode"],
    contextInput?: string,
    draftBinding?: import("@anypal/contracts").NativeComposerDraftBinding,
    executionMode: import("@anypal/contracts").StartRunInput["executionMode"] = "default",
    hidden = false,
    workspace?: {
      path?: string | undefined;
      guard?: "ask" | "allow" | undefined;
    },
  ): Promise<{ sessionId: string; runId: string }> {
    const traceId = crypto.randomUUID();
    let stageAt = performance.now();
    const stage = (phase: string, sessionId?: string) => {
      void window.pal.runs
        .timing({
          phase,
          traceId,
          ...(sessionId ? { sessionId } : {}),
          elapsedMs: Math.round(performance.now() - stageAt),
        })
        .catch(() => {});
      stageAt = performance.now();
    };
    stage("renderer.dispatch");
    selection = assistant?.selection ?? selection;
    const version = selectionVersion.current;
    // create() allocates an unsaved draft. RunService persists the first user message.
    const newSession =
      !activeRef.current ||
      !conversationMatchesMode(activeRef.current, assistantId) ||
      (!activeRef.current.messages.length &&
        !activeRef.current.scheduledSource);
    const executor =
      assistant?.executor ??
      (newSession && !hidden && !draftBinding
        ? readComposerDraft(composerDraftKey(projectId, activeRef.current?.id))
            .executor
        : undefined);
    if (
      newSession &&
      !assistantId &&
      !executor &&
      !hidden &&
      !draftBinding &&
      executionMode === "default"
    ) {
      const handlers = (await window.pal.composer.list(projectId)).filter(
        (item) => item.handlesSubmit,
      );
      stage("renderer.composer.list");
      for (const handler of handlers) {
        const receipt = await window.pal.composer.call({
          projectId,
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
          reportError(cause);
        }
        // Submission is accepted; failed refreshes must never cause duplicate sends.
        if (
          version === selectionVersion.current &&
          scopeRef.current === selectionKey &&
          projectRef.current === projectId
        ) {
          moveNewComposerDraft(projectId, receipt.sessionId);
          await select(receipt.sessionId as SessionId).catch((cause: unknown) =>
            reportError(cause),
          );
        }
        await refresh().catch((cause: unknown) => reportError(cause));
        return receipt;
      }
    }
    const target =
      (activeRef.current &&
      conversationMatchesMode(activeRef.current, assistantId)
        ? activeRef.current
        : null) ?? (await createDraft(hidden));
    stage("renderer.session.create", target.id);
    const started = await runApi.start(
      {
        projectId: assistantId ? target.projectId : projectId,
        sessionId: target.id,
        content,
        ...(executor ? { executor } : {}),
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
    stage("renderer.run.start", target.id);
    try {
      saveConversationModel(target, selection);
    } catch (cause) {
      reportError(cause);
    }
    if (
      version === selectionVersion.current &&
      scopeRef.current === selectionKey &&
      projectRef.current === projectId
    ) {
      if (newSession) moveNewComposerDraft(draftScope, target.id);
      activeRef.current = target;
      setActive(target);
    }
    // The run was accepted. A refresh failure must not restore an already sent request.
    await refresh().catch((cause: unknown) => reportError(cause));
    return { sessionId: target.id, runId: started.runId };
  }
  async function ensureSession(): Promise<void> {
    if (
      activeRef.current &&
      conversationMatchesMode(activeRef.current, assistantId)
    )
      return;
    const version = selectionVersion.current;
    const draft = await createDraft();
    if (
      version !== selectionVersion.current ||
      scopeRef.current !== selectionKey ||
      projectRef.current !== projectId
    )
      return;
    if (assistantId) moveNewComposerDraft(draftScope, draft.id);
    activeRef.current = draft;
    setActive(draft);
  }
  const visibleItems = useMemo(
    () => items.filter((item) => conversationMatchesMode(item, assistantId)),
    [items, assistantId],
  );
  return {
    fork: async (
      messageId: string,
      editContent?: string,
      selection?: ModelSelection,
    ) => {
      const source = activeRef.current;
      if (!source) throw new Error("Conversation unavailable");
      const version = selectionVersion.current;
      const branch = await window.pal.conversations.fork(
        source.id,
        source.projectId,
        messageId,
        editContent,
      );
      if (projectRef.current !== projectId || scopeRef.current !== selectionKey)
        return;
      await refresh();
      if (version === selectionVersion.current) await select(branch.id);
      if (editContent !== undefined && selection) {
        try {
          await runApi.retryQueued({
            sessionId: branch.id,
            projectId: branch.projectId,
            selection: assistant?.selection ?? selection,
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
    items: visibleItems,
    archived,
    setArchived,
    update,
    remove,
    active:
      active && conversationMatchesMode(active, assistantId) ? active : null,
    draftGeneration,
    selectionGeneration,
    error: selectionError || error,
    retryRefresh: () =>
      failedSelectionId.current
        ? select(failedSelectionId.current)
        : refresh().catch(reportError),
    refresh,
    newDraft,
    select,
    send,
  };
}
