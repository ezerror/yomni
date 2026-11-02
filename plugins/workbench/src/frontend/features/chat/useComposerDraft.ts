import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type {
  Attachment,
  ChatMessage,
  ComposerContextReference,
} from "@anypal/contracts";
import {
  composerScopedDraftKey,
  composerDraftRevision,
  persistQueueDraft,
  readComposerDraft,
  resetNewComposerDraft,
  restoreFailedDraft,
  updateComposerDraft,
  subscribeComposerDraft,
  type ComposerDraft,
  type ComposerWorkspaceDraftScope,
} from "../../app/composer-draft-store";

/** Callbacks retain their original key so late uploads cannot overwrite another chat. */
export function useComposerDraft(
  projectId: string,
  sessionId?: string,
  scope?: ComposerWorkspaceDraftScope,
  draftGeneration = 0,
) {
  const key = composerScopedDraftKey(projectId, sessionId, scope);
  const revision = composerDraftRevision(key);
  const [, render] = useReducer((value: number) => value + 1, 0);
  const previousGeneration = useRef({ projectId, draftGeneration });
  useLayoutEffect(() => {
    const previous = previousGeneration.current;
    previousGeneration.current = { projectId, draftGeneration };
    if (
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
  ]);
  useEffect(() => subscribeComposerDraft(key, render), [key]);
  const draft = readComposerDraft(key);
  const update = (patch: Partial<ComposerDraft>) => {
    if (updateComposerDraft(key, patch, revision)) render();
  };
  return {
    ...draft,
    references: draft.references ?? [],
    setReferences: (references: readonly ComposerContextReference[]) =>
      update({ references }),
    setSkill: (
      skill: import("../../app/composer-draft-store").ComposerSkill | undefined,
    ) => update({ skill }),
    setInput: (input: string) => update({ input }),
    setAttachments: (attachments: readonly Attachment[]) =>
      update({ attachments }),
    restore: (failed: ComposerDraft) =>
      update(restoreFailedDraft(readComposerDraft(key), failed)),
    restoreQueue: (messages: readonly ChatMessage[]) => {
      if (!sessionId) throw new Error("Conversation unavailable");
      persistQueueDraft(projectId, sessionId, messages, scope);
      render();
    },
  };
}
