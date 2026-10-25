import { coalescedRefresh } from "./coalesced-refresh";
import { useTranslation } from "react-i18next";
import { useWorkspaceAccount } from "../accounts/AccountGate";
import { reconcileMessages } from "./stable-messages";
import { saveConversationModel } from "./conversation-model";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  moveNewComposerDraft,
  removeComposerDraft,
  resetNewComposerDraft,
  readComposerDraft,
  composerDraftKey,
} from "../../app/composer-draft-store";
import { runApi } from "../../app/run-api";
import { conversationApi } from "../../app/conversation-api";
import type {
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
) {
  const { t } = useTranslation("core");
  const refreshQueue = useRef(coalescedRefresh());
  const reportError = (cause: unknown) => {
    console.warn("Conversation refresh or selection failed", cause);
    setError(t("conversation.refreshFailed"));
  };
  const account = useWorkspaceAccount();
  const selectionKey = `pal:last-conversation:${JSON.stringify([account, projectId])}`;
  const [items, setItems] = useState<readonly ConversationSummary[]>([]);
  const [active, setActive] = useState<Conversation | null>(null);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const [selectionGeneration, setSelectionGeneration] = useState(0);
  const [error, setError] = useState("");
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
  useEffect(() => {
    refreshVersion.current += 1;
    selectionVersion.current += 1;
    activeRef.current = null;
    setActive(null);
    setArchived(false);
    setError("");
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
            conversation.projectId !== projectId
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
  }, [projectId, selectionKey]);
  useEffect(() => {
    if (!active || active.projectId !== projectId || !active.messages.length)
      return;
    try {
      localStorage.setItem(selectionKey, active.id);
    } catch {}
  }, [projectId, selectionKey, active?.id, active?.messages.length]);
  const refreshOnce = useCallback(async () => {
    const request = ++refreshVersion.current;
    const id = activeRef.current?.id;
    const version = selectionVersion.current;
    let [list, conversation] = await Promise.all([
      listProjectIds
        ? Promise.all(
            listProjectIds.map((id) => conversationApi.list(id)),
          ).then((lists) => lists.flat())
        : conversationApi.list(projectId),
      id ? conversationApi.get(id) : Promise.resolve(null),
    ]);
    if (request !== refreshVersion.current || projectRef.current !== projectId)
      return;
    setError("");
    setItems(list.filter((item) => !item.delegationSource));
    if (conversation && selectionVersion.current === version) {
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
    }
  }, [projectId, listProjectIds]);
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
  }, [projectId, listProjectIds, refresh]);

  function newDraft(targetProjectId = projectId): void {
    try {
      localStorage.removeItem(
        `pal:last-conversation:${JSON.stringify([account, targetProjectId])}`,
      );
    } catch {}
    resetNewComposerDraft(targetProjectId);
    setArchived(false);
    selectionVersion.current += 1;
    activeRef.current = null;
    setActive(null);
    setError("");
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
    removeComposerDraft(ownerProjectId, id);
    if (activeRef.current?.id === id) {
      selectionVersion.current += 1;
      activeRef.current = null;
      setActive(null);
      setDraftGeneration((value) => value + 1);
    }
    await refresh();
  }
  async function select(id: SessionId): Promise<void> {
    if (activeRef.current?.id === id) {
      setSelectionGeneration((value) => value + 1);
      return;
    }
    const version = ++selectionVersion.current;
    const cached = cache.current.get(id);
    if (cached) {
      activeRef.current = cached;
      setActive(cached);
    }
    try {
      let conversation = await conversationApi.get(id);
      if (version !== selectionVersion.current) return;
      if (!conversation) {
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
      reportError(cause);
    }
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
    const version = selectionVersion.current;
    // create() allocates an unsaved draft. RunService persists the first user message.
    const newSession =
      !activeRef.current ||
      (!activeRef.current.messages.length &&
        !activeRef.current.scheduledSource);
    const executor =
      newSession && !hidden && !draftBinding
        ? readComposerDraft(composerDraftKey(projectId, activeRef.current?.id))
            .executor
        : undefined;
    if (
      newSession &&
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
      activeRef.current ??
      (await conversationApi.create(
        projectId,
        hidden ? { hidden: true } : undefined,
      ));
    stage("renderer.session.create", target.id);
    const started = await runApi.start(
      {
        projectId,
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
      projectRef.current === projectId
    ) {
      if (newSession) moveNewComposerDraft(projectId, target.id);
      activeRef.current = target;
      setActive(target);
    }
    // The run was accepted. A refresh failure must not restore an already sent request.
    await refresh().catch((cause: unknown) => reportError(cause));
    return { sessionId: target.id, runId: started.runId };
  }
  async function ensureSession(): Promise<void> {
    if (activeRef.current) return;
    const version = selectionVersion.current;
    const draft = await conversationApi.create(projectId);
    if (
      version !== selectionVersion.current ||
      projectRef.current !== projectId
    )
      return;
    activeRef.current = draft;
    setActive(draft);
  }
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
        projectId,
        messageId,
        editContent,
      );
      if (projectRef.current !== projectId) return;
      await refresh();
      if (version === selectionVersion.current) await select(branch.id);
      if (editContent !== undefined && selection) {
        try {
          await runApi.retryQueued({
            sessionId: branch.id,
            projectId,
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
    items,
    archived,
    setArchived,
    update,
    remove,
    active,
    draftGeneration,
    selectionGeneration,
    error,
    retryRefresh: () => refresh().catch(reportError),
    refresh,
    newDraft,
    select,
    send,
  };
}
