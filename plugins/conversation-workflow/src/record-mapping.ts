import type { ChatMessage, SessionId } from "@yomni/contracts";
import type {
  ConversationRecordJson,
  ConversationRecordMessage,
  ConversationRecordPatch,
  ConversationRecordSnapshot,
  ConversationRecordSummary,
} from "@yomni/contracts/conversation-records";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type {
  RunSessionData,
  RunSessionSnapshot,
} from "@yomni/contracts/run-state";

export function recordMessages(
  messages: readonly ChatMessage[],
): readonly ConversationRecordMessage[] {
  return messages.map(({ id, role, content, createdAt, ...native }) => ({
    id,
    role,
    content,
    createdAt,
    ...(native.attachments?.length
      ? { attachmentRefs: native.attachments.map((file) => file.id) }
      : {}),
    ...(Object.keys(native).length
      ? { metadata: { native: json(native) } }
      : {}),
  }));
}
export function recordFields(
  value: ConversationWorkflowSnapshot,
  previous: Pick<ConversationRecordSnapshot, "preferences">,
): ConversationRecordPatch {
  const presentation = json({
    hidden: value.hidden,
    pinScope: value.pinScope,
    bookmarkedMessageIds: value.bookmarkedMessageIds,
  });
  const references = json({
    workspaceBinding: value.workspaceBinding,
    scheduledSource: value.scheduledSource,
    delegationSource: value.delegationSource,
    delegateExecution: value.delegateExecution,
    branchedFrom: value.branchedFrom,
    sideConversation: value.sideConversation,
    pendingMessageLinkReplacement: value.pendingMessageLinkReplacement,
  });
  return {
    title: value.title,
    projectId: value.projectId ?? null,
    pinned: value.pinned ?? false,
    archived: value.archived ?? false,
    preferences: {
      ...previous.preferences,
      presentation: {
        ...previous.preferences.presentation,
        ...(value.sideConversation?.persistence === "temporary" ? { searchable: false } : {}),
        workflow: presentation,
      },
      references: { ...previous.preferences.references, workflow: references },
      ...(value.executionBinding || value.launchApproval
        ? {
            executorSelection: {
              ...previous.preferences.executorSelection,
              ...(value.executionBinding ? { binding: json(value.executionBinding) } : {}),
              ...(value.launchApproval ? { launchApproval: json(value.launchApproval) } : {}),
            },
          }
        : {}),
    },
  };
}
export function composeRecordHeader(
  record: ConversationRecordSummary,
): Omit<ConversationWorkflowSnapshot, "messages"> {
  const preferences = record.preferences;
  const presentation = selected(preferences.presentation?.workflow, [
    "hidden",
    "pinScope",
    "bookmarkedMessageIds",
  ]);
  const references = selected(preferences.references?.workflow, [
    "workspaceBinding",
    "scheduledSource",
    "delegationSource",
    "delegateExecution",
    "branchedFrom",
    "sideConversation",
    "pendingMessageLinkReplacement",
  ]);
  const savedBinding = preferences.executorSelection?.binding;
  const launch = selected(preferences.executorSelection?.launchApproval, [
    "adapterId", "profileId", "mode",
  ]);
  const launchApproval =
    typeof launch.adapterId === "string" &&
    launch.adapterId &&
    (launch.mode === "ask" || launch.mode === "smart" || launch.mode === "full")
      ? {
          adapterId: launch.adapterId,
          mode: launch.mode,
          ...(typeof launch.profileId === "string" && launch.profileId
            ? { profileId: launch.profileId }
            : {}),
        }
      : undefined;
  const executionBinding =
    savedBinding &&
    typeof savedBinding === "object" &&
    !Array.isArray(savedBinding)
      ? decode<NonNullable<ConversationWorkflowSnapshot["executionBinding"]>>(
          savedBinding,
        )
      : undefined;
  return {
    ...(presentation ?? {}),
    ...(references ?? {}),
    ...(executionBinding ? { executionBinding } : {}),
    ...(launchApproval ? { launchApproval } : {}),
    id: record.id as SessionId,
    ...(record.projectId ? { projectId: record.projectId } : {}),
    title: record.title,
    pinned: record.pinned,
    archived: record.archived,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.deletedAt ? { deletedAt: record.deletedAt } : {}),
    recordRevision: record.revision,
  } as Omit<ConversationWorkflowSnapshot, "messages">;
}

export function composeConversation(
  record: ConversationRecordSnapshot,
  state: RunSessionSnapshot | null,
): ConversationWorkflowSnapshot {
  const { queuedStart: _queuedStart, ...execution } = state?.data ?? {};
  return {
    ...composeRecordHeader(record),
    messages: record.messages.map(
      ({ metadata, attachmentRefs: _refs, ...message }) => ({
        ...((metadata?.native as Record<string, unknown>) ?? {}),
        ...message,
      }),
    ),
    ...execution,
    runRevision: state?.revision ?? 0,
  } as ConversationWorkflowSnapshot;
}

export function recordSideConversation(
  record: Pick<ConversationRecordSnapshot, "preferences">,
): ConversationWorkflowSnapshot["sideConversation"] {
  const value = selected(record.preferences.references?.workflow, [
    "sideConversation",
  ])?.sideConversation;
  return value == null ? undefined : decode<NonNullable<ConversationWorkflowSnapshot["sideConversation"]>>(value);
}
function selected(
  value: ConversationRecordJson | undefined,
  keys: readonly string[],
): Record<string, ConversationRecordJson> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    keys.flatMap((key) =>
      key in value
        ? [[key, (value as Record<string, ConversationRecordJson>)[key]!]]
        : [],
    ),
  );
}
export function runData(value: ConversationWorkflowSnapshot): RunSessionData {
  return {
    ...(value.run ? { run: value.run } : {}),
    ...(value.toolExecution ? { toolExecution: value.toolExecution } : {}),
    pendingInputs: value.pendingInputs ?? [],
    pendingObservations: value.pendingObservations ?? [],
    ...(value.contextCheckpoint
      ? { contextCheckpoint: value.contextCheckpoint }
      : {}),
    ...(value.goal ? { goal: value.goal } : {}),
    ...(value.inputHistory ? { inputHistory: value.inputHistory } : {}),
    ...(value.inputClosed !== undefined
      ? { inputClosed: value.inputClosed }
      : {}),
  };
}
function json(value: unknown): ConversationRecordJson {
  return JSON.parse(JSON.stringify(value)) as ConversationRecordJson;
}
function decode<T>(value: ConversationRecordJson): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
