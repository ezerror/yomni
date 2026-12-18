import { readInputPreferences } from "@yomni/ui-runtime/preference-storage";
import type {
  Attachment,
  ChatMessage,
  ComposerContextReference,
} from "@yomni/contracts";
import { z } from "zod";
import { workbenchSelectionSchema } from "./model-selection-schema";
import { composerDraftKey, composerScopedDraftKey, restoreFailedDraft, type ComposerDraft, type ComposerWorkspaceDraftScope, type ComposerDraftController } from "@yomni/plugin-sdk/composer-ui";
import { createComposerStartJournal } from "./composer-draft-start";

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

const turnAgentSchema = z.object({
  reference: executorSchema,
  name: z.string().min(1),
}).strict();

// Module factories are per slot. The account's draft controller is shared,
// but its observer must use a service port belonging to a live editor.
type ProjectWatch = (accept: (projects: ReadonlySet<string>) => void) => () => void;
type DraftStore = ComposerDraftController & {
  watchProjects(start: ProjectWatch): () => void;
};

export function createComposerDraftStore(accountKey: string, storage: Storage = accountStorage(accountKey)): DraftStore {
 const lifetime = new AbortController();
 const localStorage = storage;
const cache = new Map<string, ComposerDraft>();
const revisions = new Map<string, number>();
const deleted = new Set<string>();
const removedProjectPrefixes = new Set<string>();
const removedSessionPrefixes = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
function subscribeComposerDraft(
  key: string,
  listener: () => void,
): () => void {
  // React may finish a passive subscription after the owning view's layout cleanup.
  if (lifetime.signal.aborted) return () => {};
  const group = listeners.get(key) ?? new Set<() => void>();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(key);
  };
}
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
function discardUnsentComposerDraft(
  projectId: string,
  scope: ComposerWorkspaceDraftScope & { draftId: string },
): void {
  const key = composerScopedDraftKey(projectId, undefined, scope);
  revisions.set(key, composerDraftRevision(key) + 1);
  discardKey(key);
}

/** Reconcile only an authoritative active workspace, never a hidden canvas or failed snapshot. */
function reconcileUnsentComposerDrafts(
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

function removeComposerDraft(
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
function resetNewComposerDraft(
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

const composerDraftRevision = (key: string): number =>
  revisions.get(key) ?? 0;

/** Called only after the host confirms project removal. */
function discardProjectComposerDrafts(projectId: string): void {
  const prefix = `yomni.composer.draft.v1:${encodeURIComponent(projectId)}:`;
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
  const separator = key.indexOf(":", "yomni.composer.draft.v1:".length);
  return (
    separator >= 0 && removedProjectPrefixes.has(key.slice(0, separator + 1))
  );
};
const unavailableDraft = (key: string): boolean =>
  deleted.has(key) ||
  belongsToRemovedProject(key) ||
  [...removedSessionPrefixes].some((prefix) => key.startsWith(prefix));

function readComposerDraft(key: string): ComposerDraft {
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
      const turnAgent = turnAgentSchema.safeParse(value.turnAgent);
      draft = {
        ...(turnAgent.success ? { turnAgent: turnAgent.data } : {}),
        ...(executorSchema.safeParse(value.executor).success
          ? { executor: executorSchema.parse(value.executor) }
          : {}),
        ...(executionSchema.safeParse(value.execution).success
          ? { execution: executionSchema.parse(value.execution) }
          : {}),
        references: Array.isArray(value.references)
          ? value.references.filter(
              (item: ComposerContextReference) =>
                item &&
                typeof item.providerId === "string" &&
                typeof item.resourceId === "string" &&
                typeof item.title === "string" &&
                (item.revision === undefined ||
                  typeof item.revision === "string"),
            )
          : [],
        ...(value.skill &&
        typeof value.skill.id === "string" &&
        typeof value.skill.name === "string" &&
        value.skill.id.length <= 200 &&
        value.skill.name.length <= 120
          ? { skill: value.skill }
          : {}),
        input: value.input,
        attachments: value.attachments.filter(
          (item: Attachment) =>
            item &&
            typeof item.id === "string" &&
            typeof item.name === "string" &&
            typeof item.mimeType === "string" &&
            Number.isFinite(item.size) &&
            item.size >= 0,
        ),
      };
    }
  } catch {
    /* A corrupt or inaccessible draft must not prevent composing. */
  }
  cache.set(key, draft);
  return draft;
}

function updateComposerDraft(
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
  if (next.turnAgent) turnAgentSchema.parse(next.turnAgent);
  cache.set(key, next);
  listeners.get(key)?.forEach((listener) => listener());
  try {
    if (
      !readInputPreferences().drafts ||
      (!next.input &&
        !next.attachments.length &&
        !next.references?.length &&
        !next.skill &&
        !next.execution &&
        !next.turnAgent &&
        !next.executor)
    )
      localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* Retain the in-memory draft when disk storage is unavailable. */
  }
  return true;
}

/** Persist first so history can only be consumed after the draft has a durable copy. */
function stageEmptyComposerDraft(key: string, draft: ComposerDraft) {
  const emptyDraft = (value: Pick<ComposerDraft, "input" | "attachments" | "references" | "skill" | "turnAgent">) =>
    !value.input && !value.attachments?.length && !value.references?.length && !value.skill && !value.turnAgent;
  if (lifetime.signal.aborted || unavailableDraft(key)) return undefined;
  const previous = readComposerDraft(key);
  if (!emptyDraft(previous)) return undefined;
  let before: string | null;
  const next = { ...previous, ...draft };
  const staged = JSON.stringify(next);
  try {
    before = localStorage.getItem(key);
    if (before !== null && !emptyDraft(JSON.parse(before))) return undefined;
    localStorage.setItem(key, staged);
  } catch {
    return undefined;
  }
  cache.set(key, next);
  listeners.get(key)?.forEach((listener) => listener());
  return () => {
    if (unavailableDraft(key) || cache.get(key) !== next) return;
    try {
      if (localStorage.getItem(key) !== staged) return;
      if (before === null) localStorage.removeItem(key);
      else localStorage.setItem(key, before);
    } catch {
      return;
    }
    cache.set(key, previous);
    listeners.get(key)?.forEach((listener) => listener());
  };
}

/** Persist before removing queued originals. Failure leaves cache and queue untouched. */
function persistQueueDraft(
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
  localStorage.setItem(key, JSON.stringify(next));
  cache.set(key, next);
}

function moveNewComposerDraft(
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
      value.skill ||
      value.execution ||
      value.turnAgent ||
      value.executor
    ) {
      if (readInputPreferences().drafts) localStorage.setItem(target, JSON.stringify(value));
      else localStorage.removeItem(target);
    }
    localStorage.removeItem(source);
  } catch {
    /* The in-memory migration still preserves unsent input. */
  }
}

/** Requests are scoped to the currently mounted native composer. */
type Handler = () => Promise<void>;
const handlers = new Map<string, Handler>();
const key = (projectId: string, sessionId: string) =>
  JSON.stringify([projectId, sessionId]);
function registerComposerSubmit(
  projectId: string,
  sessionId: string,
  handler: Handler,
): () => void {
  if (lifetime.signal.aborted) return () => {};
  const id = key(projectId, sessionId);
  handlers.set(id, handler);
  return () => {
    if (handlers.get(id) === handler) handlers.delete(id);
  };
}
function requestComposerSubmit(
  projectId: string,
  sessionId: string,
): Promise<void> {
  const handler = handlers.get(key(projectId, sessionId));
  return handler
    ? handler()
    : Promise.reject(new Error("Composer unavailable"));
}


  const journal = createComposerStartJournal(localStorage);
  let refs = 0;
  const methods = { discardUnsentComposerDraft, reconcileUnsentComposerDrafts, removeComposerDraft, resetNewComposerDraft, composerDraftRevision, discardProjectComposerDrafts, readComposerDraft, updateComposerDraft, stageEmptyComposerDraft, persistQueueDraft, moveNewComposerDraft, ...journal, requestComposerSubmit };
  const editors = new Set<ProjectWatch>();
  let known: ReadonlySet<string> | undefined;
  let stop: (() => void) | undefined;
  function followEditor() {
    stop?.();
    const editor = editors.values().next().value;
    stop = editor?.(projects => {
      if (lifetime.signal.aborted || !editors.has(editor)) return;
      for (const id of known ?? []) if (!projects.has(id)) discardProjectComposerDrafts(id);
      known = projects;
    });
  }
  lifetime.signal.addEventListener("abort", () => {
    editors.clear();
    stop?.();
    stop = undefined;
  }, { once: true });
  const controller = {
    ready: true,
    watchProjects(start: ProjectWatch) {
      lifetime.signal.throwIfAborted();
      editors.add(start);
      if (editors.size === 1) followEditor();
      return () => {
        const current = editors.values().next().value;
        if (editors.delete(start) && start === current) followEditor();
      };
    },
    signal: lifetime.signal,
    subscribeComposerDraft,
    registerComposerSubmit,
    retain() {
      lifetime.signal.throwIfAborted(); ++refs;
      let released = false;
      return () => {
        if (released) return; released = true; --refs;
        if (!refs) {
          lifetime.abort(new Error("Composer UI disposed"));
          cache.clear(); revisions.clear(); listeners.clear(); handlers.clear();
        }
      };
    },
    ...Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, (...args: unknown[]) => {
      lifetime.signal.throwIfAborted();
      return (method as (...args: unknown[]) => unknown)(...args);
    }])),
  } as DraftStore;
  return controller;
}
function accountStorage(accountKey: string): Storage {
  const prefix = `yomni.composer.account:${encodeURIComponent(accountKey)}:`;
  const keys = () => Array.from({ length: globalThis.localStorage.length }, (_, index) => globalThis.localStorage.key(index)).filter((key): key is string => !!key?.startsWith(prefix));
  return {
    get length() { return keys().length; }, key: index => keys()[index]?.slice(prefix.length) ?? null,
    getItem: key => globalThis.localStorage.getItem(prefix + key),
    setItem: (key,value) => globalThis.localStorage.setItem(prefix + key,value),
    removeItem: key => globalThis.localStorage.removeItem(prefix + key),
    clear: () => { for (const key of keys()) globalThis.localStorage.removeItem(key); },
  };
}
