import type { Conversation, ConversationAgentActivity, SessionId } from "@yomni/contracts";
import { restoreRecordMessages } from "@yomni/plugin-sdk/conversation-records";
export { recordMessages } from "@yomni/plugin-sdk/conversation-records";
import type {
  ConversationRecordJson,
  ConversationRecordPatch,
  ConversationRecordSnapshot,
  ConversationRecordSummary,
} from "@yomni/contracts/conversation-records";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type {
  RunSessionData,
  RunSessionSnapshot,
} from "@yomni/contracts/run-state";
import { z } from "zod";

const modelSelection = z.object({
  profileId: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "default"]),
  harness: z.string().min(1).optional(),
  fastMode: z.boolean().optional(),
  cliReasoning: z.string().optional(),
});

export function recordFields(
  value: ConversationWorkflowSnapshot,
  previous: Pick<ConversationRecordSnapshot, "preferences">,
): ConversationRecordPatch {
  const presentation = json({
    titleOrigin: value.titleOrigin,
    hidden: value.hidden,
    workMode: value.workMode,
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
  const model = modelSelection.safeParse(preferences.modelSelection);
  const agent = selected(preferences.presentation?.lastAgent, ["name", "startedAt"]);
  const recordedAgent = typeof agent.name === "string" && agent.name.trim() &&
    typeof agent.startedAt === "string" && Number.isFinite(Date.parse(agent.startedAt))
    ? { name: agent.name, startedAt: agent.startedAt } : undefined;
  const presentation = selected(preferences.presentation?.workflow, [
    "titleOrigin",
    "hidden",
    "workMode",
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
    ...(recordedAgent ? { agent: recordedAgent } : {}),
    ...(model.success ? { modelSelection: model.data } : {}),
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

export function latestConversationAgent(
  value: Pick<Conversation, "agent" | "run" | "launchApproval">,
): ConversationAgentActivity | undefined {
  const { agent, run, launchApproval } = value;
  if (!run || (agent && Date.parse(agent.startedAt) > Date.parse(run.startedAt))) return agent;
  const native = run.launchApproval && launchApproval?.profileId === run.launchApproval.profileId
    ? launchApproval.adapterId
    : undefined;
  const name = run.agentName ?? (native === "codex" ? "Codex" : native === "claude" ? "Claude Code" :
    run.recoverableInvocation ? "Yomni" : undefined);
  return name ? { name, startedAt: run.startedAt } : undefined;
}

export function composeConversation(
  record: ConversationRecordSnapshot,
  state: RunSessionSnapshot | null,
): ConversationWorkflowSnapshot {
  const { queuedStart: _queuedStart, ...execution } = state?.data ?? {};
  return {
    ...composeRecordHeader(record),
    messages: restoreRecordMessages(record.messages),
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
