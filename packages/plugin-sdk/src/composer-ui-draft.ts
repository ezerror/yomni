import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type {
  Attachment,
  ChatMessage,
  ComposerContextReference,
} from "@yomni/contracts";
import { composerScopedDraftKey, restoreFailedDraft, type ComposerDraftController, type ComposerDraft, type ComposerSkill, type ComposerWorkspaceDraftScope } from "./composer-ui";

/** Callbacks retain their original key so late uploads cannot overwrite another chat. */
export function useComposerDraft(
  controller: ComposerDraftController,
  projectId: string,
  sessionId?: string,
  scope?: ComposerWorkspaceDraftScope,
  draftGeneration = 0,
  volatile = false,
) {
  const { composerDraftRevision, persistQueueDraft, readComposerDraft, resetNewComposerDraft, updateComposerDraft, subscribeComposerDraft } = controller;
  const key = composerScopedDraftKey(projectId, sessionId, scope);
  const revision = volatile || controller.signal.aborted ? 0 : composerDraftRevision(key);
  const inMemory = useRef<{ key: string; draft: ComposerDraft }>({ key, draft: { input: "", attachments: [] } });
  if (inMemory.current.key !== key) inMemory.current = { key, draft: { input: "", attachments: [] } };
  const [, render] = useReducer((value: number) => value + 1, 0);
  const previousGeneration = useRef({ projectId, draftGeneration });
  useLayoutEffect(() => {
    const previous = previousGeneration.current;
    previousGeneration.current = { projectId, draftGeneration };
    if (
      !volatile && !controller.signal.aborted &&
      previous.projectId === projectId &&
      previous.draftGeneration !== draftGeneration &&
      !sessionId &&
      scope &&
      !scope.draftId
    ) {
      resetNewComposerDraft(projectId, scope);
      render();
    }
  }, [
    projectId,
    sessionId,
    scope?.contributionId,
    scope?.workspaceKey,
    scope?.draftId,
    draftGeneration,
    controller,
    volatile,
  ]);
  useEffect(() => {
    if (volatile || controller.signal.aborted) return;
    const stop = subscribeComposerDraft(key, render);
    const revoke = () => render();
    controller.signal.addEventListener("abort", revoke, { once: true });
    return () => { controller.signal.removeEventListener("abort", revoke); stop(); };
  }, [key, controller, volatile]);
  const draft: ComposerDraft = controller.signal.aborted
    ? { input: "", attachments: [] }
    : volatile ? inMemory.current.draft : readComposerDraft(key);
  const update = (patch: Partial<ComposerDraft>) => {
    if (controller.signal.aborted) return;
    if (volatile) {
      if (inMemory.current.key === key) {
        inMemory.current.draft = { ...inMemory.current.draft, ...patch };
        render();
      }
      return;
    }
    if (updateComposerDraft(key, patch, revision)) render();
  };
  return {
    ...draft,
    references: draft.references ?? [],
    setReferences: (references: readonly ComposerContextReference[]) =>
      update({ references }),
    setTurnAgent: (turnAgent: ComposerDraft["turnAgent"]) => update({ turnAgent }),
    setSkill: (
      skill: ComposerSkill | undefined,
    ) => update({ skill }),
    setInput: (input: string) => update({ input }),
    setAttachments: (attachments: readonly Attachment[]) =>
      update({ attachments }),
    restore: (failed: ComposerDraft) => {
      if (!controller.signal.aborted)
        update(restoreFailedDraft(volatile ? inMemory.current.draft : readComposerDraft(key), failed));
    },
    restoreQueue: (messages: readonly ChatMessage[]) => {
      if (!sessionId) throw new Error("Conversation unavailable");
      if (volatile) {
        update(restoreFailedDraft(inMemory.current.draft, {
          input: messages.map((message) => message.content).filter(Boolean).join("\n\n"),
          attachments: messages.flatMap((message) => message.attachments ?? []),
        }));
        return;
      }
      persistQueueDraft(projectId, sessionId, messages, scope);
      render();
    },
  };
}
