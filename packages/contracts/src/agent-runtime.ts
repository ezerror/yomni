import type {
  ChatMessage,
  ContextCheckpoint,
  RunId,
  SessionId,
  ToolCall,
  TokenUsage,
  ToolImage,
} from "./session";
import type {
  ToolDefinition,
  ToolContext,
  ContextRequest,
  ContextSnippet,
  PromptSectionRequest,
  PromptSection,
} from "./plugins";

/** The same native item can be projected as both a tool row and an approval. */
export function externalToolCallIdentity(runId: string, item: { id: string; name: string }) {
  return { id: `${runId}:${item.id}`, name: `cli.${item.name}` };
}

export type ModelStreamEvent =
  | {
      readonly type: "message-phase";
      readonly phase: "commentary" | "final_answer";
    }
  | {
      readonly type: "model-blocks";
      readonly blocks: readonly Readonly<Record<string, unknown>>[];
    }
  | { readonly type: "text-delta"; readonly text: string }
  | { readonly type: "thinking-delta"; readonly text: string }
  | {
      readonly type: "tool-input-delta";
      readonly id: string;
      readonly name: string;
      readonly delta: string;
      readonly reset?: boolean;
      readonly preview?: import("./plugins").ToolInputPreview;
    }
  | {
      readonly type: "tool-call";
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: "completed";
      readonly usage?: TokenUsage;
      readonly reasoning?: ChatMessage["reasoning"];
    };

export interface ModelRequest {
  /** Optional explicit bound for tool-free inference and transports with per-call budgets. */
  readonly maxOutputTokens?: number;
  /** Ephemeral tool progress, scoped to this run and delivered by the host. */
  readonly reportToolProgress?: (
    toolCallId: string,
    message: string,
  ) => Promise<void>;
  readonly workspaceGuard?: "ask" | "allow";
  readonly recovery?: RecoveryBudgetPort;
  readonly contextCheckpoint?: ContextCheckpoint;
  readonly projectId?: string;
  readonly workspacePath?: string;
  readonly sessionId: SessionId;
  readonly runId: RunId;
  readonly messages: readonly ChatMessage[];
  /** Transient model input projection. The conversation and its attachments stay unchanged. */
  readonly userImages?: UserImageInputPlan;
  readonly tools: readonly ToolDefinition[];
  readonly signal: AbortSignal;
}

export interface UserImageSelection {
  readonly attachmentIds: readonly string[];
  readonly includeInline: boolean;
}

export type UserImageInput = ReadonlyMap<string, UserImageSelection>;

export interface UserImageInputPlan {
  readonly selected: UserImageInput;
  /** Current images and explicitly referenced images that a budget fallback must retain. */
  readonly protected: UserImageInput;
}

export interface ModelAdapter {
  planUserImages?(
    request: Pick<ModelRequest, "messages" | "runId">,
    history: readonly ChatMessage[],
  ): UserImageInputPlan;
  stream(request: ModelRequest): AsyncIterable<ModelStreamEvent>;
}

export interface AgentRuntimeDependencies {
  /** Selected model connection for runtimes using a provider-owned HTTP lease. */
  readonly apiConnection?: {
    readonly selection: import("./model-profiles").ModelSelection;
    readonly executionMode?: import("./models").StartRunInput["executionMode"];
  };
  /** Selected profile for a provider-owned native agent connection. */
  readonly nativeConnection?: Pick<
    import("./models").StartRunInput,
    "selection" | "executionMode"
  >;
  /** True when the caller authorized starting a native CLI for this run. */
  readonly nativeProcessAllowed?: boolean;
  /** External/native tools are disabled for host-controlled role/delegation runs. */
  readonly externalToolsAllowed?: boolean;
  readonly transformPromptDocument?: (
    blocks: readonly import("./prompt-document").PromptDocumentBlock[],
    request: PromptSectionRequest,
  ) => Promise<
    readonly import("./prompt-document").PromptDocumentBlock[] | undefined
  >;
  readonly collectContext?: (
    request: ContextRequest,
  ) => Promise<readonly ContextSnippet[]>;
  readonly collectPromptSections?: (
    request: PromptSectionRequest,
  ) => Promise<readonly (PromptSection & { owner: string })[]>;
  readonly waitForResume?: (signal: AbortSignal) => Promise<void>;
  readonly takeInput?: (finishing: boolean) => Promise<readonly ChatMessage[]>;
  readonly context?: ContextOptions;
  readonly model: ModelAdapter;
  readonly executor?: AgentToolExecutor;
  readonly limits?: RunLimits;
  readonly diagnostics?: DiagnosticSink;
}

export type AgentEvent =
  /** Suggested display title for the current conversation, never message content. */
  | { readonly type: "session-title"; readonly title: string }
  | {
      readonly type: "activity-message";
      readonly id: string;
      readonly order: number;
      readonly kind: "commentary" | "reasoning";
      readonly text: string;
      readonly done: boolean;
    }
  | {
      readonly type: "external-tool-output";
      readonly id: string;
      readonly delta: string;
    }
  | {
      readonly type: "external-tool";
      readonly id: string;
      readonly name: string;
      readonly executionOrigin?: Exclude<ToolCall["executionOrigin"], "yomni-plugin" | undefined>;
      readonly cliActivity?: ToolCall["cliActivity"];
      readonly input?: unknown;
      readonly status: "running" | "completed" | "failed";
      readonly output?: string;
      readonly commandOutcome?: ChatMessage["commandOutcome"];
      readonly order?: number;
      readonly images?: readonly import("./session").ToolImage[];
    }
  | { readonly type: "context-compacting" }
  | {
      readonly type: "context-usage";
      readonly breakdown?: import("./context-breakdown").ContextBreakdown;
      readonly phase: "start" | "end";
      readonly inputTokens: number;
      readonly inputBudget: number;
      readonly usage?: TokenUsage;
    }
  | {
      readonly type: "tool-round-prepared";
      readonly assistant: ChatMessage;
      /** The tool runs alongside a model stream and does not own its draft. */
      readonly preserveDraft?: boolean;
    }
  | {
      readonly type: "context-compacted";
      readonly checkpoint: ContextCheckpoint;
    }
  | ModelStreamEvent
  | { readonly type: "tool-finished"; readonly message: ChatMessage }
  | { readonly type: "tool-started"; readonly call: ToolCall }
  | {
      readonly type: "messages";
      readonly messages: readonly ChatMessage[];
      readonly preserveDraft?: boolean;
    };

export interface AgentRuntime {
  /** Consume with backpressure: persist checkpoint events before requesting the next event. */
  run(request: ModelRequest): AsyncIterable<AgentEvent>;
}

export type AgentRuntimeFactory = (
  dependencies: AgentRuntimeDependencies,
  harness?: string,
) => AgentRuntime;

/** Discoverable metadata for any plugin implementing the public agent runtime contract. */
export const AGENT_HARNESS_CONTRACT = {
  contract: "yomni.agent.harness",
  apiVersion: 1,
} as const;

/** Shared recovery accounting, with no dependency on the default Agent implementation. */
export interface RecoveryBudgetPort {
  readonly limit: number;
  readonly used: number;
  tryConsume(kind: RecoveryKind): boolean;
  resetAfterSuccess(): void;
}
export type RecoveryKind = "transport" | "context" | "continuation";

/** Host retains permission enforcement, approval and result ownership. */
export interface AgentToolExecutor {
  /** Complete currently permitted catalog, for guidance and execution metadata, not prompt serialization. */
  catalog?(context?: ToolContext): readonly ToolDefinition[];
  definitions(context?: ToolContext): readonly ToolDefinition[];
  observeToolInput?(
    call: { id: string; name: string; delta: string; reset?: boolean },
    context: ToolContext,
  ): Promise<import("./plugins").ToolInputPreview | undefined>;
  title(name: string): string;
  execute(
    call: ToolCall,
    context: ToolContext,
    maxResultBytes?: number,
    /** Token limit is independent of the legacy byte limit (o200k probe). */
    maxResultTokens?: number,
  ): Promise<string>;
  completedCall(
    sessionId: string,
    callId: string,
  ):
    | {
        /** Managed files explicitly supplied with a user interaction. Binary data stays in the content store. */
        readonly attachments?: NonNullable<ChatMessage["attachments"]>;
        readonly toolProvenance?: NonNullable<ChatMessage["toolProvenance"]>;
        readonly images?: readonly ToolImage[];
      }
    | undefined;
}

export interface ContextOptions {
  /** Per-result token cap, normally 30% of the configured model window. */
  readonly maxToolResultTokens?: number;
  /** Conservative estimate, not a provider tokenizer or a claimed model window. */
  readonly inputBudget?: number;
  readonly summaryInputBudget?: number;
}

export interface RunLimits {
  readonly maxSteps?: number;
  readonly maxDurationMs?: number;
  readonly maxTokens?: number;
}

/** Metadata only: prompts, tool arguments, credentials and results are never logged. */
export interface RunDiagnostic {
  readonly phase: "model" | "tool" | "compaction";
  readonly step: number;
  readonly durationMs: number;
  readonly firstEventMs?: number;
  readonly toolId?: string;
  readonly toolCallCount?: number;
  readonly usage?: TokenUsage;
  readonly outcome: "completed" | "interrupted";
}

export type DiagnosticSink = (event: RunDiagnostic) => void;

/** In-process runtime v1: dependencies contain host capabilities and cannot be cloned. */
export const AGENT_RUNTIME_CONTRACT = {
  contract: "yomni.agent.runtime",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface AgentRunInvocation {
  readonly dependencies: AgentRuntimeDependencies;
  readonly request: ModelRequest;
}
