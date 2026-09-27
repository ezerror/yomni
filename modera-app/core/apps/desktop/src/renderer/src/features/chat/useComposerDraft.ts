import { useReducer } from "react";
import type { Attachment, ChatMessage, ComposerContextReference } from "@modera/contracts";

type Draft = { input: string; attachments: readonly Attachment[]; references?: readonly ComposerContextReference[] };
const cache = new Map<string, Draft>();
const deleted = new Set<string>();
const draftKey = (projectId: string, sessionId?: string) =>
  `modera.composer.draft.v1:${encodeURIComponent(projectId)}:${sessionId ?? "new"}`;
export function removeComposerDraft(projectId: string, sessionId: string) {
  const key = draftKey(projectId, sessionId);
  deleted.add(key);
  cache.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    /* Storage may be unavailable. */
  }
}

export function restoreFailedDraft(current: Draft, failed: Draft): Draft {
  return {
    ...((current.references || failed.references) ? { references: [...new Map([...(failed.references ?? []), ...(current.references ?? [])].map(item => [JSON.stringify([item.providerId, item.resourceId]), item])).values()] } : {}),
    input: current.input
      ? `${failed.input}${failed.input ? "\n\n" : ""}${current.input}`
      : failed.input,
    attachments: [
      ...new Map(
        [...failed.attachments, ...current.attachments].map((item) => [
          item.id,
          item,
        ]),
      ).values(),
    ],
  };
}
const empty = (): Draft => ({ input: "", attachments: [] });

/** Persist before removing queued originals. Failure leaves both cache and queue untouched. */
export function persistQueueDraft(projectId: string, sessionId: string, messages: readonly ChatMessage[]): void {
  const key = draftKey(projectId, sessionId);
  if (deleted.has(key)) throw new Error("Conversation unavailable");
  const next = restoreFailedDraft(read(key), {
    input: messages.map(message => message.content).filter(Boolean).join("\n\n"),
    attachments: messages.flatMap(message => message.attachments ?? []),
  });
  if (next.attachments.length > 8 || next.input.length > 1000000)
    throw new Error("Queue exceeds draft limits; move fewer messages");
  localStorage.setItem(key, JSON.stringify(next));
  cache.set(key, next);
}

export function moveNewComposerDraft(projectId: string, sessionId: string) {
  const source = draftKey(projectId);
  const target = draftKey(projectId, sessionId);
  const value = read(source);
  if (deleted.has(target)) return;
  cache.set(target, value);
  cache.set(source, empty());
  try {
    if (value.input || value.attachments.length || value.references?.length)
      localStorage.setItem(target, JSON.stringify(value));
    localStorage.removeItem(source);
  } catch {
    /* The in-memory migration still preserves unsent input. */
  }
}

function read(key: string): Draft {
  const cached = cache.get(key);
  if (cached) return cached;
  let draft = empty();
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      value &&
      typeof value.input === "string" &&
      Array.isArray(value.attachments)
    ) {
      draft = {
        references: Array.isArray(value.references) ? value.references.filter((item: ComposerContextReference) => item && typeof item.providerId === "string" && typeof item.resourceId === "string" && typeof item.title === "string" && (item.revision === undefined || typeof item.revision === "string")).slice(0, 16) : [],
        input: value.input,
        attachments: value.attachments
          .filter(
            (item: Attachment) =>
              item &&
              typeof item.id === "string" &&
              typeof item.name === "string" &&
              typeof item.mimeType === "string" &&
              Number.isFinite(item.size) &&
              item.size >= 0,
          )
          .slice(0, 8),
      };
    }
  } catch {
    /* A corrupt or inaccessible draft must not prevent composing. */
  }
  cache.set(key, draft);
  return draft;
}

/** Callbacks retain their original key so late upload/send completions cannot overwrite another chat. */
export function useComposerDraft(projectId: string, sessionId?: string) {
  const key = draftKey(projectId, sessionId);
  const [, render] = useReducer((value: number) => value + 1, 0);
  const draft = read(key);
  const update = (patch: Partial<Draft>) => {
    if (deleted.has(key)) return;
    const next = { ...read(key), ...patch };
    cache.set(key, next);
    try {
      if (!next.input && !next.attachments.length && !next.references?.length) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Retain the in-memory draft when disk storage is unavailable. */
    }
    render();
  };
  return {
    ...draft,
    references: draft.references ?? [],
    setReferences: (references: readonly ComposerContextReference[]) => update({ references }),
    setInput: (input: string) => update({ input }),
    setAttachments: (attachments: readonly Attachment[]) =>
      update({ attachments }),
    restore: (failed: Draft) => update(restoreFailedDraft(read(key), failed)),
    restoreQueue: (messages: readonly ChatMessage[]) => {
      if (!sessionId) throw new Error("Conversation unavailable");
      persistQueueDraft(projectId, sessionId, messages);
      render();
    },
  };
}
