import { useSyncExternalStore } from "react";
import type {
  Attachment,
  ChatMessage,
  ComposerContextReference,
  ConversationExecutorRef,
  ModelSelection,
  ModelProfile,
  NativeComposerDraftBinding,
} from "@yomni/contracts";
export type ComposerSkill = { id: string; name: string };
// Draft-only delimiters keep literal mentions distinct from bound references.
export const composerInlineToken = (ref: ComposerContextReference) =>
  "\uFFF9@" + ref.title.replace(/[\uFFF9\uFFFB\r\n]/g, " ") + "\uFFFB";
export const visibleComposerText = (input: string) => input.replace(/[\uFFF9\uFFFB]/g, "");
export const composerSkillMarker = "\uFFFC";
export type ComposerTurnAgent = NonNullable<ChatMessage["turnAgent"]>;
export type ComposerDraft = {
  turnAgent?: ComposerTurnAgent | undefined;
  executor?: ConversationExecutorRef | undefined;
  input: string;
  attachments: readonly Attachment[];
  references?: readonly ComposerContextReference[];
  skill?: ComposerSkill | undefined;
  execution?: { selection: ModelSelection; roleId?: string | undefined };
};
export type ComposerDraftStartScope = Pick<
  NativeComposerDraftBinding,
  "projectId" | "workbenchId" | "workspaceKey" | "draftId" | "revision"
>;
export interface ComposerDraftReceipt {
  revision: number;
  state: "started";
  sessionId: string;
  runId: string;
}
export interface ComposerDraftController {
  readonly ready: boolean;
  readonly signal: AbortSignal;
  stageEmptyComposerDraft?(key: string, draft: ComposerDraft): (() => void) | undefined;
  retain(): () => void;
  subscribeComposerDraft(key: string, listener: () => void): () => void;
  composerDraftRevision(key: string): number;
  readComposerDraft(key: string): ComposerDraft;
  updateComposerDraft(
    key: string,
    patch: Partial<ComposerDraft>,
    expectedRevision?: number,
  ): boolean;
  discardUnsentComposerDraft(
    projectId: string,
    scope: ComposerWorkspaceDraftScope & { draftId: string },
  ): void;
  reconcileUnsentComposerDrafts(
    projectId: string,
    scope: Pick<ComposerWorkspaceDraftScope, "contributionId" | "workspaceKey">,
    activeIds: readonly string[],
  ): void;
  removeComposerDraft(projectId: string, sessionId: string): void;
  resetNewComposerDraft(
    projectId: string,
    scope?: ComposerWorkspaceDraftScope,
  ): void;
  discardProjectComposerDrafts(projectId: string): void;
  persistQueueDraft(
    projectId: string,
    sessionId: string,
    messages: readonly ChatMessage[],
    scope?: ComposerWorkspaceDraftScope,
  ): void;
  moveNewComposerDraft(projectId: string, sessionId: string): void;
  readComposerDraftReceipt(
    scope: ComposerDraftStartScope,
  ): ComposerDraftReceipt | undefined;
  recordComposerDraftReceipt(
    scope: ComposerDraftStartScope,
    started: { sessionId: string; runId: string },
  ): void;
  composerDraftStartBlocked(scope: ComposerDraftStartScope): boolean;
  claimComposerDraftStart(scope: ComposerDraftStartScope): void;
  registerComposerSubmit(
    projectId: string,
    sessionId: string,
    handler: () => Promise<void>,
  ): () => void;
  requestComposerSubmit(projectId: string, sessionId: string): Promise<void>;
}

export const composerDraftKey = (projectId: string, sessionId?: string) =>
  `yomni.composer.draft.v1:${encodeURIComponent(projectId)}:${sessionId ?? "new"}`;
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

export function restoreFailedDraft(
  current: ComposerDraft,
  failed: ComposerDraft,
): ComposerDraft {
  return {
    ...(current.turnAgent || failed.turnAgent
      ? { turnAgent: current.turnAgent ?? failed.turnAgent }
      : {}),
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

interface ComposerDraftLink {
  current?: ComposerDraftController | undefined;
  listeners: Set<() => void>;
}
/** The shared SDK retains references only. Draft data and storage belong to the publishing owner. */
function link(accountKey: string): ComposerDraftLink {
  const global = globalThis as typeof globalThis & {
    __yomniTrustedRenderer?: {
      composerDraftLinks?: Map<string, ComposerDraftLink>;
    };
  };
  const shared = (global.__yomniTrustedRenderer ??= {});
  const links = (shared.composerDraftLinks ??= new Map());
  let value = links.get(accountKey);
  if (!value) {
    value = { listeners: new Set() };
    links.set(accountKey, value);
  }
  return value;
}
export function getComposerDraftController(
  accountKey: string,
): ComposerDraftController | undefined {
  const current = link(accountKey).current;
  return current?.signal.aborted ? undefined : current;
}
export function publishComposerDraftController(
  accountKey: string,
  controller: ComposerDraftController,
): () => void {
  controller.signal.throwIfAborted();
  const value = link(accountKey);
  value.current = controller;
  const revoke = () => {
    controller.signal.removeEventListener("abort", revoke);
    if (value.current !== controller) return;
    value.current = undefined;
    for (const listener of value.listeners) listener();
  };
  controller.signal.addEventListener("abort", revoke, { once: true });
  for (const listener of value.listeners) listener();
  return revoke;
}
const unavailableSignal = AbortSignal.abort(new Error("Composer unavailable"));
const emptyDraft: ComposerDraft = Object.freeze({ input: "", attachments: [] });
const missing = () => {
  throw new Error("Composer unavailable");
};
const unavailable: ComposerDraftController = {
  ready: false,
  signal: unavailableSignal,
  retain: () => () => {},
  subscribeComposerDraft: () => () => {},
  composerDraftRevision: () => 0,
  readComposerDraft: () => emptyDraft,
  updateComposerDraft: () => false,
  discardUnsentComposerDraft: () => {},
  reconcileUnsentComposerDrafts: () => {},
  removeComposerDraft: () => {},
  resetNewComposerDraft: () => {},
  discardProjectComposerDrafts: () => {},
  persistQueueDraft: missing,
  moveNewComposerDraft: () => {},
  readComposerDraftReceipt: () => undefined,
  recordComposerDraftReceipt: missing,
  composerDraftStartBlocked: () => true,
  claimComposerDraftStart: missing,
  registerComposerSubmit: () => () => {},
  requestComposerSubmit: async () => missing(),
};
export function useComposerDrafts(accountKey = ""): ComposerDraftController {
  const value = link(accountKey);
  const snapshot = () => getComposerDraftController(accountKey) ?? unavailable;
  return useSyncExternalStore(
    (listener) => {
      value.listeners.add(listener);
      return () => {
        value.listeners.delete(listener);
      };
    },
    snapshot,
    snapshot,
  );
}

export interface ChatComposerProps {
  readonly turnAgent?: ComposerTurnAgent | undefined;
  readonly onTurnAgent?: ((agent: ComposerTurnAgent | undefined) => void) | undefined;
  readonly listTurnAgents?: ((signal: AbortSignal) => Promise<readonly ComposerTurnAgent[]>) | undefined;
  /** Workspace controls rendered before the composer's approval control. */
  readonly toolbarContext?: import("react").ReactNode;
  /** Optional display for draft references. Resolution still belongs to their registered source. */
  readonly describeReference?: (reference: ComposerContextReference) => {
    icon: import("react").ReactNode;
    label: string;
    status?: string | undefined;
    detail?: string | undefined;
    summary?: string | undefined;
    action?: { label: string; run: () => void } | undefined;
  } | undefined;
  readonly inlineChoices?: readonly {
    reference: ComposerContextReference;
    icon: import("react").ReactNode;
    detail: string;
  }[];
  readonly renderReferenceTools?: (select: (ref: ComposerContextReference) => void) => import("react").ReactNode;
  readonly launchApprovalMode?: import("@yomni/contracts").ApprovalMode | undefined;
  /** Native conversation settings can bind an unsent draft and track writes before send. */
  readonly modeSettings?: {
    readonly projectId: string;
    readonly sessionId?: string | undefined;
    readonly prepareSession?: (() => Promise<string | undefined>) | undefined;
    readonly onAction: (action: Promise<boolean>) => void;
  } | undefined;
  readonly workMode?: import("@yomni/contracts").ConversationWorkMode | undefined;
  readonly showPluginSurfaces?: boolean;
  readonly accountKey?: string;
  readonly onDrafts?:
    | ((controller: ComposerDraftController | undefined) => void)
    | undefined;
  readonly showMetrics?: boolean;
  readonly skill?: ComposerSkill | undefined;
  readonly onSkill: (skill: ComposerSkill | undefined) => void;
  readonly references: readonly import("@yomni/contracts").ComposerContextReference[];
  readonly onReferences: (
    references: readonly import("@yomni/contracts").ComposerContextReference[],
  ) => void;
  readonly projectId: string;
  readonly sessionId?: string | undefined;
  readonly autoFocus?: boolean;
  readonly focusRequest?: number;
  readonly inputHistory?: readonly string[];
  readonly attachments?: readonly import("@yomni/contracts").Attachment[];
  readonly onAttachments?: (
    files: readonly import("@yomni/contracts").Attachment[],
  ) => void;
  readonly onAttachmentError?: (error: string) => void;
  readonly context?: import("@yomni/contracts").RunMetrics["context"];
  readonly liveStartedAt?: number | undefined;
  /** Aggregate of persisted turns, separate from the last model context. */
  readonly sessionMetrics?: import("@yomni/contracts").RunMetrics | undefined;
  readonly liveMetrics?: import("@yomni/contracts").RunMetrics | undefined;
  readonly runKey?: string | undefined;
  readonly runActivity?: "waiting" | "generating" | "tool";
  readonly runOutcome?: "completed" | "cancelled" | "failed" | undefined;
  readonly compacting?: boolean;
  readonly input: string;
  readonly onInput: (value: string) => void;
  readonly selection: ModelSelection;
  readonly selectionLocked?: boolean;
  readonly onSelection: (value: ModelSelection) => void;
  readonly profiles: readonly ModelProfile[];
  readonly running: boolean;
  readonly waitForCompletion?: boolean;
  readonly pending: boolean;
  readonly onSend: () => void;
  readonly onResume?: () => void;
  readonly onScheduleMessage?: (input: { id: string; at: string }) => Promise<void>;
  readonly onSideChat?: (question: string, attachmentIds: readonly string[]) => Promise<boolean>;
  readonly onCommandMessage?: (sessionId: string) => void | Promise<void>;
  readonly executionMode: NonNullable<
    import("@yomni/contracts").StartRunInput["executionMode"]
  >;
  readonly onExecutionMode: (
    mode: NonNullable<
      import("@yomni/contracts").StartRunInput["executionMode"]
    >,
  ) => void;
  readonly advancedModeAvailable: boolean;
  readonly onSteer: () => void;
  readonly onCancel: () => void;
  readonly onEscape?: () => boolean;
  readonly onSettings: () => void;
}

export { useComposerDraft } from "./composer-ui-draft";
