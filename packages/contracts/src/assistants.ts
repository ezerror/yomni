import type {
  Conversation,
  ConversationSummary,
  RunId,
  SessionId,
} from "./session";
import type { ConversationExecutorRef } from "./conversation-executors";
import type { DelegateDefinition } from "./plugin-delegation";
import type { ModelSelection, RunEvent, StartedRun } from "./models";
import type { HostResult } from "./host-result";

/** Long-lived identity. Execution defaults use the same role contract as other agents. */
export interface AssistantSummary {
  readonly id: string;
  readonly name: string;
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

export interface AssistantTask {
  readonly id: string;
  readonly assistantId: string;
  readonly originSessionId: SessionId;
  readonly sessionId: SessionId;
  readonly projectId?: string;
  readonly title: string;
  readonly prompt: string;
  readonly status:
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  readonly runId?: RunId;
  readonly result?: string;
  readonly deliveryMessageId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly at?: string;
  readonly intervalSeconds?: number;
}

export const ASSISTANTS_CONTRACT = {
  contract: "pal.assistants",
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
  tasks(id: string): Promise<HostResult<readonly AssistantTask[]>>;
  startTask(input: {
    readonly assistantId: string;
    readonly originSessionId: SessionId;
    readonly title: string;
    readonly prompt: string;
    readonly projectId?: string;
    readonly selection?: ModelSelection;
    readonly at?: string;
    readonly intervalSeconds?: number;
  }): Promise<HostResult<AssistantTask>>;
  cancelTask(id: string): Promise<HostResult<void>>;
  readonly memory: {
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

/** Internal ports retain the existing execution engine and model selection behavior. */
export interface AssistantRunPort {
  start(input: import("./models").StartRunInput): Promise<StartedRun>;
  cancel(runId: RunId): void;
  isSessionBusy(sessionId: string): boolean;
}

export type AssistantRunEvent = RunEvent;
