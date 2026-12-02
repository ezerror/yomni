import type { Conversation } from "@yomni/contracts";
import {
  CONVERSATION_WORKFLOW_QUERY_METHODS,
  CONVERSATION_WORKFLOW_WRITE_METHODS,
  CONVERSATION_WORKFLOW_EXECUTION_METHODS,
  CONVERSATION_WORKFLOW_QUEUE_METHODS,
  type ConversationWorkflowOperations,
} from "@yomni/contracts/conversation-workflow";
import type { ConversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";

/** This token belongs to the current desktop navigation, never the stored project relationship. */
const ungroupedRoute = "independent";
const domainProject = (value: unknown) =>
  value === ungroupedRoute ? undefined : value;
type RouteResult<T> =
  T extends Promise<infer Value>
    ? Promise<RouteResult<Value>>
    : T extends readonly (infer Item)[]
      ? readonly RouteResult<Item>[]
      : T extends object
        ? "projectId" extends keyof T
          ? Omit<
              {
                [Key in keyof T]: Key extends "scheduledSource"
                  ? RouteResult<T[Key]>
                  : T[Key];
              },
              "projectId"
            > & { readonly projectId: string }
          : T
        : T;
type DesktopOperations = {
  [Key in keyof ConversationWorkflowOperations]: (
    ...args: Parameters<ConversationWorkflowOperations[Key]>
  ) => RouteResult<ReturnType<ConversationWorkflowOperations[Key]>>;
};

/** Presentation client only. Records, execution state, queues and cleanup belong to their plugins. */
export type ConversationService = DesktopOperations & {
  resolveWorkspaceResource(
    projectId: string,
    resourceId: string,
    path: string,
  ): Promise<string>;
  onChanged(
    listener: (
      value: import("@yomni/contracts").ConversationCatalogEvent,
    ) => void,
  ): () => void;
  onCreated(listener: (value: Conversation) => void): () => void;
};
export type {
  UnstartedRunReconciliation,
  ToolExecutionUpdate,
} from "@yomni/contracts/conversation-workflow";

const projectArgument: Readonly<Record<string, number>> = {
  list: 0,
  create: 0,
  createDelegate: 0,
  discardDrafts: 0,
  claimQueuedInput: 1,
  markQueuedInputFailed: 1,
  clearQueuedInputs: 1,
  changeQueuedInput: 1,
  previewMessageDeletion: 1,
  deleteMessageTurn: 1,
  setBookmark: 1,
  fork: 1,
  workspaceSession: 1,
  scheduledWorkspace: 1,
  setWorkspaceBinding: 1,
  workspaceUsers: 0,
  workspaceUsersByPath: 0,
  stageSetup: 1,
  updateSetupActivity: 1,
  beginRun: 1,
  reconcileUnstartedRun: 1,
  finishRun: 1,
  acknowledgeObservation: 1,
  settleGoal: 1,
  setScheduledRoleExecution: 1,
  appendMessage: 2,
  appendUiMessage: 1,
  queueInput: 1,
  recoverToolExecution: 1,
};
const routedResults = new Set([
  "get",
  "getSummary",
  "getForDisplay",
  "list",
  "catalog",
  "create",
  "createDelegate",
  "update",
  "fork",
  "setWorkspaceBinding",
  "workspaceUsers",
  "workspaceUsersByPath",
  "listRuns",
  "pendingObservationIntents",
  "pendingPluginCleanups",
  "beginRun",
  "appendMessage",
  "appendUiMessage",
]);
function routeResult(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(routeResult);
  if (!value || typeof value !== "object") return value;
  return {
    ...value,
    projectId: (value as { projectId?: string }).projectId ?? ungroupedRoute,
    ...("scheduledSource" in value && value.scheduledSource
      ? { scheduledSource: routeResult(value.scheduledSource) }
      : {}),
  };
}

export function desktopConversationClient(
  client: ConversationWorkflowClient,
  resources?: {
    resolve(
      projectId: string,
      resourceId: string,
      path: string,
    ): Promise<string>;
  },
): ConversationService {
  const result: Record<string, unknown> = {};
  const operations = client as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  for (const method of [
    ...CONVERSATION_WORKFLOW_QUERY_METHODS,
    ...CONVERSATION_WORKFLOW_WRITE_METHODS,
    ...CONVERSATION_WORKFLOW_EXECUTION_METHODS,
    ...CONVERSATION_WORKFLOW_QUEUE_METHODS,
  ]) {
    result[method] = async (...args: unknown[]) => {
      const index = projectArgument[method];
      if (index !== undefined && index < args.length)
        args[index] = domainProject(args[index]);
      if (method === "setScheduledSource" && args[1]) {
        const { projectId, ...source } = args[1] as { projectId?: string };
        const selected = domainProject(projectId);
        args[1] = { ...source, ...(selected ? { projectId: selected } : {}) };
      }
      if (method === "setScheduledRoleExecution" && args.length > 3)
        args[3] = domainProject(args[3]);
      const value = await operations[method]!(...args);
      return routedResults.has(method) ? routeResult(value) : value;
    };
  }
  result.onChanged = (
    listener: Parameters<ConversationService["onChanged"]>[0],
  ) =>
    client.onChanged((value) =>
      listener({
        ...value,
        deleted: value.deleted === true,
        projectId: value.projectId ?? ungroupedRoute,
      }),
    );
  result.onCreated = (
    listener: Parameters<ConversationService["onCreated"]>[0],
  ) =>
    client.onCreated((value) => listener(routeResult(value) as Conversation));
  result.resolveWorkspaceResource = (
    projectId: string,
    resourceId: string,
    path: string,
  ) => {
    if (!resources)
      return Promise.reject(
        new Error(
          "Enable the workspace resource provider before opening this conversation",
        ),
      );
    return resources.resolve(projectId, resourceId, path);
  };
  return result as ConversationService;
}
