import type { RunId, SessionId } from "@yomni/contracts";
import type {
  ConversationWorkflowSnapshot as NativeConversation,
  ConversationWorkflowSummary as NativeConversationSummary,
} from "@yomni/contracts/conversation-workflow";
import type { ConversationExecutorRef } from "@yomni/contracts";
import type { DelegateDefinition } from "@yomni/contracts";
import type { ModelSelection } from "@yomni/contracts";
import type { HostResult } from "@yomni/contracts";

/** Long-lived identity. Execution defaults use the same role contract as other agents. */
export interface AssistantSummary {
  readonly id: string;
  readonly name: string;
  readonly avatar?: string;
  readonly prompt: string;
  readonly executor: ConversationExecutorRef;
  readonly memoryEnabled: boolean;
  /** Persistent directory owned by this assistant, shared by its chats and tasks. */
  readonly workspacePath: string;
  readonly selection?: ModelSelection;
  readonly tools?: DelegateDefinition["tools"];
  readonly childAgents?: readonly ConversationExecutorRef[];
  readonly mainSessionId?: SessionId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AssistantInput {
  readonly name: string;
  readonly avatar?: string;
  readonly prompt: string;
  readonly memoryEnabled?: boolean;
  readonly selection?: ModelSelection | null;
  readonly tools?: DelegateDefinition["tools"];
  readonly childAgents?: readonly ConversationExecutorRef[];
}

export interface AssistantMemoryRecord {
  readonly id: string;
  readonly assistantId: string;
  readonly kind: "preference" | "fact" | "note";
  readonly text: string;
  readonly source: {
    readonly kind: "manual" | "user" | "task" | "subagent";
    readonly sessionId?: string;
    readonly runId?: string;
    readonly messageId?: string;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const ASSISTANT_MEMORY_READ_OPERATIONS = [
  "handshake",
  "stats_counts",
  "stats_growth",
  "stats_atom_kinds",
  "recent_journal",
  "list_atoms",
  "list_raw_events",
  "list_entities",
  "list_episodes",
  "list_journal",
  "list_candidates",
  "get_atom",
  "get_entity",
  "get_episode",
  "get_raw_event",
  "get_candidate",
  "terminal_about_me",
  "terminal_current_focus",
  "terminal_things_you_told_me",
  "terminal_recent_stories",
  "terminal_entities",
  "tree",
  "documents_get",
  "conversation_records",
  "settings_get",
  "status",
  "storage_check",
  "storage_backups",
  "portable_export",
] as const;
export const ASSISTANT_MEMORY_WRITE_OPERATIONS = [
  "create_atom",
  "replace_atom",
  "deprecate_atom",
  "promote_candidate",
  "reject_candidate",
  "extract",
  "reconcile_documents",
  "document_save",
  "settings_save",
  "storage_backup",
  "storage_optimize",
  "storage_restore",
  "storage_delete_backup",
  "portable_import",
  "entity_page_save",
  "entity_page_regenerate",
  "forget_session",
] as const;
export type AssistantMemoryOperation =
  | (typeof ASSISTANT_MEMORY_READ_OPERATIONS)[number]
  | (typeof ASSISTANT_MEMORY_WRITE_OPERATIONS)[number];
export interface AssistantMemorySettings {
  readonly automatic: boolean;
  readonly trigger: "idle" | "interval";
  readonly idleSeconds: number;
  readonly intervalSeconds: number;
  readonly selection: ModelSelection | null;
  readonly maxTokens: number;
  readonly thinking: "auto" | "off" | "on";
  readonly extraBody: Readonly<Record<string, unknown>>;
  readonly lightTimeoutSeconds: number;
  readonly heavyTimeoutSeconds: number;
  readonly maxRetries: number;
  readonly retryBackoffSeconds: number;
  readonly proactive: {
    readonly enabled: boolean;
    readonly activeStart: string;
    readonly activeEnd: string;
    readonly minIntervalHours: number;
    readonly maxIntervalHours: number;
  };
}

export const ASSISTANTS_CONTRACT = {
  contract: "yomni.assistants",
  apiVersion: 1,
} as const;

export interface AssistantsApi {
  list(): Promise<HostResult<readonly AssistantSummary[]>>;
  create(input: AssistantInput): Promise<HostResult<AssistantSummary>>;
  update(
    input: Partial<AssistantInput> & { readonly id: string },
  ): Promise<HostResult<AssistantSummary>>;
  remove(id: string): Promise<HostResult<void>>;
  open(
    id: string,
    options?: { readonly fresh?: boolean; readonly projectId?: string },
  ): Promise<HostResult<Conversation>>;
  conversations(
    id: string,
  ): Promise<HostResult<readonly ConversationSummary[]>>;
  readonly memory: {
    request<T = unknown>(
      id: string,
      operation: AssistantMemoryOperation,
      input?: Readonly<Record<string, unknown>>,
    ): Promise<HostResult<T>>;
    list(id: string): Promise<HostResult<readonly AssistantMemoryRecord[]>>;
    save(
      id: string,
      input: {
        readonly id?: string;
        readonly text: string;
        readonly kind: AssistantMemoryRecord["kind"];
      },
    ): Promise<HostResult<AssistantMemoryRecord>>;
    remove(id: string, entryId: string): Promise<HostResult<void>>;
  };
  onChanged(listener: () => void): () => void;
}

export interface AssistantConversationIdentity {
  readonly id: string;
  readonly kind: "chat" | "task";
  readonly originSessionId?: SessionId;
  readonly taskId?: string;
}
export interface ConversationSummary extends NativeConversationSummary {
  readonly assistant?: AssistantConversationIdentity;
}
export interface Conversation extends NativeConversation {
  readonly assistant?: AssistantConversationIdentity;
}
