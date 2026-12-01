import type { ChatMessage, SessionId } from "@yomni/contracts";
import type {
  ConversationRecordJson,
  ConversationRecordMessage,
  ConversationRecordPatch,
  ConversationRecordSnapshot,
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
        workflow: presentation,
      },
      references: { ...previous.preferences.references, workflow: references },
      ...(value.executionBinding
        ? {
            executorSelection: {
              ...previous.preferences.executorSelection,
              binding: json(value.executionBinding),
            },
          }
        : {}),
    },
  };
}
export function composeConversation(
  record: ConversationRecordSnapshot,
  state: RunSessionSnapshot | null,
): ConversationWorkflowSnapshot {
  const { queuedStart: _queuedStart, ...execution } = state?.data ?? {};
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
    "pendingMessageLinkReplacement",
  ]);
  const savedBinding = preferences.executorSelection?.binding;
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
    id: record.id as SessionId,
    ...(record.projectId ? { projectId: record.projectId } : {}),
    title: record.title,
    pinned: record.pinned,
    archived: record.archived,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.deletedAt ? { deletedAt: record.deletedAt } : {}),
    messages: record.messages.map(
      ({ metadata, attachmentRefs: _refs, ...message }) => ({
        ...((metadata?.native as Record<string, unknown>) ?? {}),
        ...message,
      }),
    ),
    ...execution,
    recordRevision: record.revision,
    runRevision: state?.revision ?? 0,
  } as ConversationWorkflowSnapshot;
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
