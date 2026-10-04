import { useEffect, useReducer } from "react";
import type { Attachment, ChatMessage, ComposerContextReference } from "@modera/contracts";
import {
  composerDraftKey,
  composerNodeDraftKey,
  composerDraftRevision,
  persistQueueDraft,
  readComposerDraft,
  restoreFailedDraft,
  updateComposerDraft,
  subscribeComposerDraft,
  type ComposerDraft,
  type ComposerNodeDraftScope,
} from "../../app/composer-draft-store";

/** Callbacks retain their original key so late uploads cannot overwrite another chat. */
export function useComposerDraft(projectId: string, sessionId?: string, scope?: ComposerNodeDraftScope) {
  const key = sessionId && scope ? composerNodeDraftKey(projectId, sessionId, scope) : composerDraftKey(projectId, sessionId);
  const revision = composerDraftRevision(key);
  const [, render] = useReducer((value: number) => value + 1, 0);
  useEffect(() => subscribeComposerDraft(key, render), [key]);
  const draft = readComposerDraft(key);
  const update = (patch: Partial<ComposerDraft>) => {
    if (updateComposerDraft(key, patch, revision)) render();
  };
  return {
    ...draft,
    references: draft.references ?? [],
    setReferences: (references: readonly ComposerContextReference[]) => update({ references }),
    setInput: (input: string) => update({ input }),
    setAttachments: (attachments: readonly Attachment[]) => update({ attachments }),
    restore: (failed: ComposerDraft) => update(restoreFailedDraft(readComposerDraft(key), failed)),
    restoreQueue: (messages: readonly ChatMessage[]) => {
      if (!sessionId) throw new Error("Conversation unavailable");
      persistQueueDraft(projectId, sessionId, messages, scope);
      render();
    },
  };
}
