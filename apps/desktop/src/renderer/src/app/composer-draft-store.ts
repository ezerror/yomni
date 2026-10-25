import type {
  Attachment,
  ChatMessage,
  ComposerContextReference,
} from "@anypal/contracts";
import { z } from "zod";
import { workbenchSelectionSchema } from "./model-selection-schema";

const executionSchema = z
  .object({
    selection: workbenchSelectionSchema,
    roleId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/)
      .optional(),
  })
  .strict();
const executorSchema = z
  .object({ source: z.string().min(1).max(120), id: z.string().min(1).max(64) })
  .strict();
export type ComposerSkill = { id: string; name: string };
export const composerSkillMarker = "\uFFFC";
export type ComposerDraft = {
  executor?: z.infer<typeof executorSchema> | undefined;
  input: string;
  attachments: readonly Attachment[];
  references?: readonly ComposerContextReference[];
  skill?: ComposerSkill | undefined;
  execution?: z.infer<typeof executionSchema>;
};
const cache = new Map<string, ComposerDraft>();
const revisions = new Map<string, number>();
const deleted = new Set<string>();
const removedProjectPrefixes = new Set<string>();
const removedSessionPrefixes = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
export function subscribeComposerDraft(
  key: string,
  listener: () => void,
): () => void {
  const group = listeners.get(key) ?? new Set<() => void>();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(key);
  };
}
export const composerDraftKey = (projectId: string, sessionId?: string) =>
  `pal.composer.draft.v1:${encodeURIComponent(projectId)}:${sessionId ?? "new"}`;
export interface ComposerWorkspaceDraftScope {
  contributionId: string;
  workspaceKey: string;
  messageId?: string;
  draftId?: string;
}
export interface ComposerNodeDraftScope extends ComposerWorkspaceDraftScope {
  messageId: string;
}
export const composerNodeDraftKey = (
  projectId: string,
  sessionId: string,
  scope: ComposerNodeDraftScope,
) =>
  `${composerDraftKey(projectId, sessionId)}:node:${[scope.contributionId, scope.workspaceKey, scope.messageId].map(encodeURIComponent).join(":")}`;
export const composerScopedDraftKey = (
  projectId: string,
  sessionId?: string,
  scope?: ComposerWorkspaceDraftScope,
): string => {
  if (scope?.draftId !== undefined) {
    if (
      !scope.draftId ||
      !scope.contributionId ||
      !scope.workspaceKey ||
      sessionId ||
      scope.messageId !== undefined
    )
      throw new Error(
        "Unsent node draft cannot be bound to a native session or message",
      );
    return `${composerDraftKey(projectId)}:draft:${[scope.contributionId, scope.workspaceKey, scope.draftId].map(encodeURIComponent).join(":")}`;
  }
  return scope
    ? sessionId && scope.messageId
      ? composerNodeDraftKey(projectId, sessionId, {
          ...scope,
          messageId: scope.messageId,
        })
      : `${composerDraftKey(projectId, sessionId)}:canvas:${[scope.contributionId, scope.workspaceKey].map(encodeURIComponent).join(":")}`
    : composerDraftKey(projectId, sessionId);
};
const empty = (): ComposerDraft => ({ input: "", attachments: [] });

function discardKey(key: string): void {
  deleted.add(key);
  cache.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    /* Storage may be unavailable. */
  }
  listeners.get(key)?.forEach((listener) => listener());
}

/** Cancelling an unsent node never deletes its parent conversation or sibling drafts. */
export function discardUnsentComposerDraft(
  projectId: string,
  scope: ComposerWorkspaceDraftScope & { draftId: string },
): void {
  const key = composerScopedDraftKey(projectId, undefined, scope);
  revisions.set(key, composerDraftRevision(key) + 1);
  discardKey(key);
}

/** Reconcile only an authoritative active workspace, never a hidden canvas or failed snapshot. */
export function reconcileUnsentComposerDrafts(
  projectId: string,
  scope: Pick<ComposerWorkspaceDraftScope, "contributionId" | "workspaceKey">,
  activeIds: readonly string[],
): void {
  const prefix = `${composerDraftKey(projectId)}:draft:${[scope.contributionId, scope.workspaceKey].map(encodeURIComponent).join(":")}:`;
  const active = new Set(
    activeIds.map((id) => `${prefix}${encodeURIComponent(id)}`),
  );
  const keys = new Set(
    [...cache.keys()].filter((key) => key.startsWith(prefix)),
  );
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {
    /* Cached inputs can still be retired when storage is unavailable. */
  }
  for (const key of keys)
    if (!active.has(key)) {
      revisions.set(key, composerDraftRevision(key) + 1);
      discardKey(key);
    }
}

export function removeComposerDraft(
  projectId: string,
  sessionId: string,
): void {
  const base = composerDraftKey(projectId, sessionId),
    prefix = `${base}:`;
  removedSessionPrefixes.add(prefix);
  const keys = new Set([base]);
  for (const key of cache.keys()) if (key.startsWith(prefix)) keys.add(key);
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {
    /* In-memory drafts are still discarded. */
  }
  for (const key of keys) discardKey(key);
}

/** A new conversation starts blank; callbacks from its previous composer cannot restore old text. */
export function resetNewComposerDraft(
  projectId: string,
  scope?: ComposerWorkspaceDraftScope,
): void {
  const key = composerScopedDraftKey(projectId, undefined, scope);
  revisions.set(key, (revisions.get(key) ?? 0) + 1);
  cache.set(key, empty());
  try {
    localStorage.removeItem(key);
  } catch {
    /* Keep the in-memory reset. */
  }
}

export const composerDraftRevision = (key: string): number =>
  revisions.get(key) ?? 0;

/** Called only after the host confirms project removal. */
export function discardProjectComposerDrafts(projectId: string): void {
  const prefix = `pal.composer.draft.v1:${encodeURIComponent(projectId)}:`;
  removedProjectPrefixes.add(prefix);
  const keys = new Set<string>([composerDraftKey(projectId)]);
  for (const key of cache.keys()) if (key.startsWith(prefix)) keys.add(key);
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {
    /* In-memory drafts are still discarded. */
  }
  for (const key of keys) discardKey(key);
}

const belongsToRemovedProject = (key: string): boolean => {
  const separator = key.indexOf(":", "pal.composer.draft.v1:".length);
  return (
    separator >= 0 && removedProjectPrefixes.has(key.slice(0, separator + 1))
  );
};
const unavailableDraft = (key: string): boolean =>
  deleted.has(key) ||
  belongsToRemovedProject(key) ||
  [...removedSessionPrefixes].some((prefix) => key.startsWith(prefix));

export function restoreFailedDraft(
  current: ComposerDraft,
  failed: ComposerDraft,
): ComposerDraft {
  return {
    ...(current.skill || failed.skill
      ? { skill: current.skill ?? failed.skill }
      : {}),
    ...(current.references || failed.references
      ? {
          references: [
            ...new Map(
              [...(failed.references ?? []), ...(current.references ?? [])].map(
                (item) => [
                  JSON.stringify([item.providerId, item.resourceId]),
                  item,
                ],
              ),
            ).values(),
          ],
        }
      : {}),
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

export function readComposerDraft(key: string): ComposerDraft {
  if (unavailableDraft(key)) return empty();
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
        ...(executorSchema.safeParse(value.executor).success
          ? { executor: executorSchema.parse(value.executor) }
          : {}),
        ...(executionSchema.safeParse(value.execution).success
          ? { execution: executionSchema.parse(value.execution) }
          : {}),
        references: Array.isArray(value.references)
          ? value.references
              .filter(
                (item: ComposerContextReference) =>
                  item &&
                  typeof item.providerId === "string" &&
                  typeof item.resourceId === "string" &&
                  typeof item.title === "string" &&
                  (item.revision === undefined ||
                    typeof item.revision === "string"),
              )
              .slice(0, 16)
          : [],
        ...(value.skill &&
        typeof value.skill.id === "string" &&
        typeof value.skill.name === "string" &&
        value.skill.id.length <= 200 &&
        value.skill.name.length <= 120
          ? { skill: value.skill }
          : {}),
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

export function updateComposerDraft(
  key: string,
  patch: Partial<ComposerDraft>,
  expectedRevision = composerDraftRevision(key),
): boolean {
  if (unavailableDraft(key) || expectedRevision !== composerDraftRevision(key))
    return false;
  if (patch.execution !== undefined)
    patch = { ...patch, execution: executionSchema.parse(patch.execution) };
  const next = { ...readComposerDraft(key), ...patch };
  if (next.executor) executorSchema.parse(next.executor);
  cache.set(key, next);
  listeners.get(key)?.forEach((listener) => listener());
  try {
    if (
      !next.input &&
      !next.attachments.length &&
      !next.references?.length &&
      !next.skill &&
      !next.execution &&
      !next.executor
    )
      localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* Retain the in-memory draft when disk storage is unavailable. */
  }
  return true;
}

/** Persist before removing queued originals. Failure leaves cache and queue untouched. */
export function persistQueueDraft(
  projectId: string,
  sessionId: string,
  messages: readonly ChatMessage[],
  scope?: ComposerWorkspaceDraftScope,
): void {
  const key = composerScopedDraftKey(projectId, sessionId, scope);
  if (unavailableDraft(key)) throw new Error("Conversation unavailable");
  const next = restoreFailedDraft(readComposerDraft(key), {
    input: messages
      .map((message) => message.content)
      .filter(Boolean)
      .join("\n\n"),
    attachments: messages.flatMap((message) => message.attachments ?? []),
  });
  if (next.attachments.length > 8 || next.input.length > 1000000)
    throw new Error("Queue exceeds draft limits; move fewer messages");
  localStorage.setItem(key, JSON.stringify(next));
  cache.set(key, next);
}

export function moveNewComposerDraft(
  projectId: string,
  sessionId: string,
): void {
  const source = composerDraftKey(projectId);
  const target = composerDraftKey(projectId, sessionId);
  const value = readComposerDraft(source);
  if (deleted.has(target) || belongsToRemovedProject(source)) return;
  cache.set(target, value);
  cache.set(source, empty());
  try {
    if (
      value.input ||
      value.attachments.length ||
      value.references?.length ||
      value.skill
    )
      localStorage.setItem(target, JSON.stringify(value));
    localStorage.removeItem(source);
  } catch {
    /* The in-memory migration still preserves unsent input. */
  }
}
