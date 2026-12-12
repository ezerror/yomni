import type {
  HostResult,
  PluginWorkspaceModeProps,
  WorkspaceModeSnapshot,
  ConversationPatch,
  SessionId,
  ConversationExecutorCatalog,
  ToolSettingsSnapshot,
} from "@yomni/contracts";
import type {
  AssistantsApi,
  Conversation,
  AssistantConversationIdentity,
} from "../shared/types";
import { ASSISTANT_MEMORY_READ_OPERATIONS } from "../shared/types";
import { executeAssistantOperation } from "./operation-client";
import type {
  GroupChat,
  GroupConfigure,
  GroupInteractionInput,
  GroupSend,
  GroupSummary,
} from "../shared/group-chat";
let current:
  | {
      api: PluginWorkspaceModeProps<unknown>["api"];
      snapshot: WorkspaceModeSnapshot;
    }
  | undefined;
export function configureClient(
  api: PluginWorkspaceModeProps<unknown>["api"],
  snapshot: WorkspaceModeSnapshot,
): void {
  current = { api, snapshot };
}
export function currentSnapshot(): WorkspaceModeSnapshot {
  if (!current) throw new Error("Companion interface is unavailable");
  return current.snapshot;
}
async function call<T>(operation: string, input?: unknown): Promise<T> {
  if (!current) throw new Error("Companion interface is unavailable");
  return executeAssistantOperation<T>(current.api, operation, input);
}
async function result<T>(
  operation: string,
  input?: unknown,
): Promise<HostResult<T>> {
  return { ok: true, value: await call<T>(operation, input) };
}
const assistants: AssistantsApi = {
  list: () => result("list"),
  create: (input) => result("create", input),
  update: (input) => result("update", input),
  remove: (id) => result("remove", { id }),
  open: (id, options) => result("open", { id, ...options }),
  conversations: (id) => result("conversations", { id }),
  memory: {
    request: (id, operation, input) =>
      result(
        ASSISTANT_MEMORY_READ_OPERATIONS.includes(
          operation as (typeof ASSISTANT_MEMORY_READ_OPERATIONS)[number],
        )
          ? "memoryInspect"
          : "memoryManage",
        { id, operation, ...(input ? { input } : {}) },
      ),
    list: (id) => result("memoryList", { id }),
    save: (id, input) => result("memorySave", { id, input }),
    remove: (id, entryId) => result("memoryRemove", { id, entryId }),
  },
  onChanged: (listener) => current!.api.onChanged(listener),
};
export const client = {
  assistants,
  groups: {
    list: () => call<readonly GroupSummary[]>("groupList"),
    get: (id: string) => call<GroupChat>("groupGet", { id }),
    create: (input: GroupConfigure) => call<GroupChat>("groupCreate", input),
    update: (id: string, input: GroupConfigure) =>
      call<GroupChat>("groupUpdate", { id, ...input }),
    remove: (id: string) => call<void>("groupRemove", { id }),
    send: (input: GroupSend) => call<GroupChat>("groupSend", input),
    questionDraft: (draftId: string, answer?: import("@yomni/ui").AskUserAnswer) => call<import("@yomni/ui").AskUserAnswer | null>("groupQuestionDraft", {draftId, ...(answer ? {answer} : {})}),
    pickQuestionFiles: (draftId: string) => call<readonly import("@yomni/contracts").Attachment[]>("groupPickQuestionFiles", {draftId}),
    respond: (input: GroupInteractionInput) =>
      call<void>("groupRespond", input),
    stop: (id: string) => call<void>("groupStop", { id }),
    retry: (id: string, messageId: string) =>
      call<GroupChat>("groupRetry", { id, messageId }),
    workspace: (id: string) => call<string>("groupWorkspace", { id }),
  },
  conversations: {
    ownership: (id: SessionId) =>
      result<AssistantConversationIdentity | null>("conversationOwnership", {
        id,
      }),
    get: (id: SessionId) => result<Conversation>("conversationGet", { id }),
    update: (id: SessionId, patch: ConversationPatch) =>
      result<Conversation>("conversationUpdate", { id, patch }),
    delete: (id: SessionId, forgetDerivedData?: boolean) =>
      call<void>("conversationRemove", { id, forgetDerivedData }),
  },
  executors: {
    list: () => result<ConversationExecutorCatalog>("executors"),
  },
  tools: { settings: () => call<ToolSettingsSnapshot>("tools") },
};
