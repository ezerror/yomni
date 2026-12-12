import type {
  ChatMessage,
  RunId,
  RunLifecycle,
  RunMetrics,
  SessionId,
} from "./session";

export type {
  ModelProtocol,
  ReasoningEffort,
  PluginModelOption,
  ModelRuntimeBudget,
  ModelProfile,
  SaveModelProfileInput,
  DiscoverModelsInput,
  ModelSelection,
  AgentHarnessOption,
} from "./model-profiles";
import type { ModelSelection } from "./model-profiles";

export interface StartRunInput {
  /** Continue this exact terminal run in the existing conversation. */
  readonly resumeRunId?: RunId;
  /** A catalog reference resolved and bound to the conversation by the host. */
  readonly executor?:
    | import("./conversation-executors").ConversationExecutorRef
    | undefined;
  /** Resolve a single agent for this run only, without binding the session. */
  readonly turnExecutor?: import("./conversation-executors").ConversationExecutorRef;
  /** User-selected behavior for this turn. Persisted with the initiating message. */
  readonly executionMode?: "default" | "goal" | undefined;
  /** Host-selected override for a plugin-owned canvas run. */
  readonly workspacePath?: string | undefined;
  /** Per-run Codex boundary chosen and confirmed in the native workbench. */
  readonly workspaceGuard?: "ask" | "allow" | undefined;
  /** The content already contains selected evidence; do not append native history. */
  readonly contextMode?: "compiled" | undefined;
  /** Original question before appending compiled evidence; presentation/provenance only. */
  readonly contextInput?: string | undefined;
  readonly attachmentIds?: readonly string[];
  readonly projectId: string;
  readonly sessionId: SessionId;
  readonly content: string;
  readonly selection: ModelSelection;
}

export interface StartedRun {
  readonly runId: RunId;
}

export interface RunSnapshot extends RunLifecycle {
  /** IDs of native interaction calls currently awaiting the user. Cleared on settlement. */
  readonly awaitingInput?: readonly string[];
  readonly awaitingChildren?: boolean;
  readonly messagePhase?: "commentary" | "final_answer" | undefined;
  readonly compaction?: "running" | "completed";
  readonly eventSequence?: number;
  readonly toolCalls?: readonly import("./session").ToolCall[];
  readonly toolResults?: readonly ChatMessage[];
  readonly activityMessages?: readonly ChatMessage[];
  readonly projectId: string;
  readonly sessionId: SessionId;
}

export type RunEvent = RunEventPayload & { readonly eventSequence?: number };
type RunEventPayload =
  | {
      readonly type: "model.activity";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly message: ChatMessage;
    }
  | {
      readonly type: "tool.output.delta";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly toolCallId: string;
      readonly delta: string;
    }
  | {
      readonly type: "run.input.wait";
      readonly waiting: boolean;
      readonly toolCallId: string;
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "run.delegation.wait";
      readonly waiting: boolean;
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "model.message.phase";
      readonly phase: "commentary" | "final_answer";
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "run.compaction";
      readonly state: "running" | "completed";
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "run.input.queued" | "run.queue.changed";
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "tool.finished";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly message: ChatMessage;
    }
  | {
      readonly type: "run.step.saved";
      /** Native CLI tools do not end the current assistant stream. */
      readonly preserveDraft?: boolean;
      readonly messages: readonly ChatMessage[];
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "tool.started";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly name: string;
      readonly call: import("./session").ToolCall;
    }
  | {
      readonly type: "tool.input.delta";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly toolCallId: string;
      readonly name: string;
      readonly deltaLength: number;
      readonly reset?: boolean;
      readonly preview?: import("./plugins").ToolInputPreview;
    }
  | {
      readonly type: "tool.progress";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly toolCallId: string;
      readonly message: string;
    }
  | {
      readonly type: "run.metrics";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly metrics: RunMetrics;
    }
  | {
      readonly type: "run.started";
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "model.text.delta";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly delta: string;
    }
  | {
      readonly type: "model.thinking.delta";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly delta: string;
    }
  | {
      readonly type: "run.completed";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly message: ChatMessage;
    }
  | {
      readonly type: "run.cancelled";
      readonly sessionId: SessionId;
      readonly runId: RunId;
    }
  | {
      readonly type: "run.failed";
      readonly sessionId: SessionId;
      readonly runId: RunId;
      readonly message: string;
      readonly interrupted?: true;
      readonly modelIssue?: import("./model-errors").ModelConnectionError;
    };
