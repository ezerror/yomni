import type {
  ChatMessage,
  RunId,
  RunLifecycle,
  RunMetrics,
  SessionId,
} from "./session";

export type ModelProtocol = "openai-chat" | "anthropic-messages";
export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "default";

/** Public model picker metadata, excluding endpoints and credentials. */
export interface PluginModelOption {
  readonly profileId: string;
  readonly name: string;
  readonly models: readonly string[];
  readonly efforts?: Readonly<Record<string, readonly ReasoningEffort[]>>;
  readonly defaultEfforts?: Readonly<Record<string, ReasoningEffort>>;
  /** Presence selects CLI-native reasoning semantics, including an empty option list.
   * IDs are opaque provider values. Omit selection.cliReasoning to follow the CLI default. */
  readonly cliReasoningOptions?: Readonly<
    Record<string, readonly import("./connections").CliReasoningOption[]>
  >;
}

export interface ModelRuntimeBudget {
  /** Explicit provider-documented combined input/output window; never inferred from ID. */
  readonly contextWindowTokens?: number;
  /** Conservative input estimation units, not provider tokens. */
  readonly contextInputBudget?: number;
  readonly maxOutputTokens?: number;
}

export interface ModelProfile {
  /** Absent on older profiles, which are conversation models. */
  readonly purpose?: "chat" | "embedding";
  /** Resolved catalog facts; never persisted as user overrides. */
  readonly modelCatalog?: Readonly<
    Record<string, import("./model-configuration").CatalogModel>
  >;
  readonly connection?: import("./model-configuration").ModelConnection;
  readonly providerId?: string;
  readonly modelConfigurations?: Readonly<
    Record<string, import("./model-configuration").ModelConfiguration>
  >;
  readonly headers?: Readonly<Record<string, string>>;
  readonly modelBudgets?: Readonly<Record<string, ModelRuntimeBudget>>;
  readonly contextInputBudget?: number;
  readonly promptCaching?: boolean;
  readonly enabled: boolean;
  readonly id: string;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly availableModels?: readonly string[];
  /** Explicitly added IDs, retained when disabled. Absent on legacy profiles. */
  readonly manualModels?: readonly string[];
  readonly hasApiKey: boolean;
  readonly updatedAt: string;
}

export interface SaveModelProfileInput {
  readonly purpose?: "chat" | "embedding";
  readonly providerId?: string;
  readonly modelConfigurations?: Readonly<
    Record<string, import("./model-configuration").ModelConfiguration>
  >;
  readonly headers?: Readonly<Record<string, string>>;
  readonly modelBudgets?: Readonly<Record<string, ModelRuntimeBudget>>;
  readonly contextInputBudget?: number;
  readonly promptCaching?: boolean;
  readonly enabled?: boolean;
  readonly id?: string;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly availableModels?: readonly string[];
  /** Explicitly added IDs, including disabled models. */
  readonly manualModels?: readonly string[];
  /** Empty means preserve the existing secret while editing. */
  readonly apiKey?: string;
}

export interface DiscoverModelsInput {
  readonly purpose?: "chat" | "embedding";
  readonly headers?: Readonly<Record<string, string>>;
  readonly profileId?: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly seedModels: readonly string[];
}

export interface ModelSelection {
  /** CLI-native option identifier. API requests continue to use reasoningEffort. */
  readonly cliReasoning?: string | undefined;
  readonly profileId: string;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
}

export interface StartRunInput {
  /** A catalog reference resolved and bound to the conversation by the host. */
  readonly executor?:
    | import("./conversation-executors").ConversationExecutorRef
    | undefined;
  /** User-selected behavior for this turn. Persisted with the initiating message. */
  readonly executionMode?: "default" | "plan" | "goal" | undefined;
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
  readonly projectId: string;
  readonly sessionId: SessionId;
}

export type RunEvent = RunEventPayload & { readonly eventSequence?: number };
type RunEventPayload =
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
    };
