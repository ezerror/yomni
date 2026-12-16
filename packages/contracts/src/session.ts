export type SessionId = string & { readonly __brand: "SessionId" };
export type RunId = string & { readonly __brand: "RunId" };

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface TokenUsage {
  /** Includes cache reads/writes; cache counters are subsets, not extra tokens. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
}

export interface RunMetrics {
  /** Host-observed first non-empty text delta; retained with the run metrics. */
  readonly firstTextAt?: string;
  readonly context?: {
    readonly breakdown?: import("./context-breakdown").ContextBreakdown;
    readonly outputTokens?: number;
    readonly inputTokens: number;
    readonly inputBudget: number;
    readonly usage?: TokenUsage;
  };
  readonly model: string;
  readonly durationMs: number;
  readonly thinkingDurationMs: number;
  readonly thinkingTokens: number;
  readonly thinkingTokensEstimated: boolean;
  readonly usage: TokenUsage;
  readonly usageSource: "provider" | "estimate";
}

export interface ToolImage {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly data: string;
}
export interface Attachment {
  readonly browserAnnotation?: import("./web-preview").BrowserAnnotationMetadata;
  readonly codeReviewAnnotation?: CodeReviewAnnotation;
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  /** Short display-only excerpt for text pasted into the composer. */
  readonly previewText?: string;
}

export interface CodeReviewAnnotation {
  readonly id: string;
  readonly panelId: string;
  readonly runId: string;
  readonly path: string;
  readonly side: "before" | "after";
  readonly startLine: number;
  readonly endLine: number;
  readonly comment: string;
  readonly excerpt: string;
}

/** Host-derived text; never a model summary or an execution instruction. */
export interface AttachmentExtraction {
  readonly attachment: Attachment;
  readonly revision: string;
  readonly text: string;
  readonly format:
    | "text"
    | "pdf"
    | "docx"
    | "doc"
    | "pptx"
    | "ppt"
    | "xlsx"
    | "xls"
    | "xlsb"
    | "xlsm"
    | "ods"
    | "audio";
  readonly truncated: boolean;
  readonly pages?: number;
  readonly durationSeconds?: number;
  readonly warnings: readonly string[];
}

/** Work presentation is independent of executor and approval settings. */
export type ConversationWorkMode = "coding" | "office";

/** A completed file explicitly delivered by an assistant or plugin.
 * Open through the workspace file provider, never as a shell command. */
export interface ConversationArtifact {
  readonly path: string;
  readonly title?: string;
}

export interface ChatMessage {
  readonly artifacts?: readonly ConversationArtifact[];
  /** Visible answer without the separately rendered delivery links. */
  readonly artifactBody?: string;
  /** Committed attribution for one turn. Resolve the reference again on retry. */
  readonly turnAgent?: {
    readonly reference: import("./conversation-executors").ConversationExecutorRef;
    readonly name: string;
  };
  /** Internal boundary for a run continued without a new user message. */
  readonly continuationOf?: RunId;
  /** Presentation receipt for a previous run, excluded from model input. */
  readonly runInterruption?: RunInterruption;
  /** Previous saved user messages replaced by a successful edit in this conversation. */
  readonly previousLinkIds?: readonly string[];
  /** Host provenance used to avoid importing an engine's own output back into its thread. */
  readonly sourceRunId?: RunId;
  /** Producer-declared presentation provenance; not part of the model message. */
  readonly contextCategory?: import("./context-breakdown").ContextCategory;
  /** Host-owned presentation of a plugin's pre-run setup; excluded from model input. */
  readonly setupActivity?: {
    readonly runId: RunId;
    readonly owner: string;
    readonly title: string;
    readonly completedTitle: string;
    readonly status: "running" | "done" | "failed" | "cancelled";
    readonly steps: readonly {
      readonly label: string;
      readonly detail?: string;
    }[];
  };
  readonly executionMode?: "default" | "goal";
  /** Persisted input boundary, separate from the retained conversation history. */
  readonly contextMode?: "compiled";
  readonly contextInput?: string;
  /** Host-generated selected-context audit; metadata is not injected into the model. */
  readonly selectedContext?: import("./plugin-scheduling").ScheduledContextManifest;
  readonly delegationReport?: import("./plugin-delegation").DelegationReportSource;
  /** Host presentation metadata; never injected into model messages. */
  readonly changes?: readonly import("./run-changes").RunChangesSummary[];
  readonly uiAttachments?: readonly import("./plugin-ui").PluginMessageAttachment[];
  /** Scheduling hint while in pendingInputs; legacy values remain readable. */
  readonly queueTiming?: "safe-boundary" | "after-turn" | "steer";
  /** The model and harness selected when this follow-up was queued. */
  readonly queueSelection?: import("./model-profiles").ModelSelection;
  readonly queueFailure?: {
    readonly message: string;
    readonly failedAt: string;
    readonly retryOnly?: true;
  };
  /** Execution-time host provenance; never accepted from model tool arguments. */
  readonly toolProvenance?: {
    readonly tool: string;
    readonly owner: string;
    readonly version: string;
  };
  readonly attachments?: readonly Attachment[];
  readonly reasoning?: {
    readonly durationMs: number;
    readonly tokens: number;
    readonly estimated: boolean;
  };
  /** Provider phase, when supplied; absent for providers without phase metadata. */
  readonly phase?: "commentary" | "final_answer";
  /** Position at which an external activity first appeared within its run. */
  readonly activityOrder?: number;
  readonly images?: readonly ToolImage[];
  readonly toolCalls?: readonly ToolCall[];
  /** Provider-native blocks needed for signed thinking replay. */
  readonly modelBlocks?: readonly Readonly<Record<string, unknown>>[];
  readonly id: string;
  readonly role: MessageRole;
  readonly content: string;
  readonly createdAt: string;
  /** UTF-16 length of retained tool output when content only contains its display preview. */
  readonly toolOutputLength?: number;
  /** References the original opaque ToolCall.id; transports map both sides together. */
  readonly toolCallId?: string;
  readonly thinking?: string;
  readonly metrics?: RunMetrics;
  /** Elapsed time reported for a restored CLI turn, independent of usage metrics. */
  readonly turnDurationMs?: number;
  readonly outcome?: "completed" | "cancelled" | "failed";
  /** A completed native tool's display data, separate from the model-visible result. */
  readonly toolFileChange?:
    | { readonly path: string; readonly patch: string }
    | { readonly path: string; readonly after: string };
  /** Runtime-reported metadata for a finished command. Tool content remains plain output. */
  readonly commandOutcome?: {
    readonly exitCode?: number;
    readonly durationMs?: number;
    readonly approvalDeclined?: true;
  };
}

export interface RunInterruption {
  readonly startMessageId?: string;
  readonly status: "interrupted" | "cancelled";
}

export interface ToolCall {
  /** Provider-normalized presentation data, separate from executable tool input. */
  readonly cliActivity?: CliToolActivity;
  /** Position at which an external tool first appeared within its run. */
  readonly activityOrder?: number;
  /** Execution origin recorded by the host or external runtime. */
  readonly executionOrigin?:
    | "yomni-plugin"
    | "codex-native"
    | "claude-native"
    | "external-mcp"
    | "external-client";
  /** Live output only. Completed tool messages store the authoritative result. */
  readonly outputPreview?: string;
  /** Host-generated approval snapshot, never model-provided. */
  readonly approvalPreview?: unknown;
  readonly title?: string;
  /** Opaque provider identity, retained verbatim in history; wire limits belong to model adapters. */
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export type CliToolActivity =
  | { readonly kind: "file-read"; readonly path: string }
  | { readonly kind: "progress"; readonly runningLabel: string; readonly completedLabel: string }
  | { readonly kind: "image-view"; readonly paths: readonly string[] };

export interface SideConversationSource {
  readonly parentSessionId: SessionId;
  readonly persistence: "attached" | "temporary";
  readonly inheritedMessageCount: number;
  readonly selectedText?: string;
}

export interface ConversationSummary {
  readonly workMode?: ConversationWorkMode;
  /** Most recent known execution agent, independent of the model name. */
  readonly agent?: ConversationAgentActivity;
  /** Host-owned workspace resource selected for this conversation. */
  readonly workspaceBinding?: {
    readonly resourceId: string;
    readonly path: string;
  };
  readonly goal?: {
    readonly objective: string;
    readonly status: "active" | "paused" | "complete" | "budget-limited";
    readonly iterations: number;
    readonly cycleIterations?: number;
    readonly lastRunId?: RunId;
    readonly startMessageId?: string;
    readonly endMessageId?: string;
    readonly startedAt?: string;
    readonly completedAt?: string;
  };
  readonly delegationSource?: import("./plugin-delegation").DelegationSource;
  readonly sideConversation?: SideConversationSource;
  readonly run?: RunLifecycle;
  readonly projectId: string;
  readonly pinned?: boolean;
  /** Missing scope preserves legacy global pins. */
  readonly pinScope?: "project" | "global";
  readonly archived?: boolean;
  readonly hidden?: boolean;
  /** Tombstone prevents late run results from resurrecting removed conversations. */
  readonly deletedAt?: string;
  readonly id: SessionId;
  readonly title: string;
  readonly updatedAt: string;
}

export interface ConversationAgentActivity {
  readonly name: string;
  readonly startedAt: string;
}

export interface ConversationSearchMessageMatch {
  readonly messageId: string;
  readonly role: Exclude<MessageRole, "system">;
  readonly excerpt: string;
}

export interface ConversationSearchResult {
  readonly id: SessionId;
  readonly projectId?: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly matchedContent?: string;
  readonly matchedMessageId?: string;
  /** Returned when the caller requests multiple message matches. */
  readonly messageMatches?: readonly ConversationSearchMessageMatch[];
}

export interface ConversationPatch {
  readonly workMode?: ConversationWorkMode;
  readonly goalAction?: "pause" | "resume" | "clear" | "complete";
  readonly title?: string;
  readonly pinned?: boolean;
  /** Missing scope preserves legacy global pins. */
  readonly pinScope?: "project" | "global";
  readonly archived?: boolean;
  readonly hidden?: boolean;
}

export interface Conversation extends ConversationSummary {
  /** Action approval mode bound to the native adapter used to open this chat. */
  readonly launchApproval?: {
    readonly adapterId: string;
    readonly profileId?: string;
    readonly mode: import("./mcp").ApprovalMode;
  };
  readonly executionBinding?: import("./conversation-executors").ConversationExecutionBinding;
  readonly delegateExecution?: import("./plugin-delegation").DelegateExecution;
  /** Host-bound provenance, not part of the model's context. */
  readonly scheduledSource?: {
    readonly owner: string;
    readonly taskId: string;
    readonly workbenchId: string;
    /** Conversation from which the scheduler prepared this worker. */
    readonly originSessionId?: string;
    readonly projectId: string;
    readonly presentation?: import("./plugin-scheduling").TaskSourcePresentation;
    readonly baseCommit?: string;
    readonly workspace?: import("./plugin-scheduling").ScheduledTaskWorkspace;
    readonly conversationMode?: "native";
  };
  /** Host-only message navigation metadata; never part of model input. */
  readonly bookmarkedMessageIds?: readonly string[];
  readonly branchedFrom?: {
    readonly sessionId: SessionId;
    readonly messageId: string;
    readonly inheritedMessageCount?: number;
    /** Stable branch message identities; deletions must not admit later messages. */
    readonly inheritedMessageIds?: readonly string[];
  };
  /** Attachment IDs awaiting deletion/reference reconciliation; contains no filenames or content. */
  readonly pendingAttachmentCleanup?: readonly string[];
  readonly pendingPluginCleanup?: {
    readonly owners: readonly string[];
    readonly forgetDerivedData: boolean;
  };
  readonly pendingObservations?: readonly PendingRunObservation[];
  readonly toolExecution?: ToolExecutionCheckpoint;
  readonly pendingInputs?: readonly ChatMessage[];
  readonly contextCheckpoint?: ContextCheckpoint;
  readonly createdAt: string;
  readonly messages: readonly ChatMessage[];
}

export interface PendingRunObservation {
  readonly runId: RunId;
  readonly startMessageId: string;
  readonly endMessageId: string;
  readonly selection: import("./models").ModelSelection;
}

export type RunLifecycleStatus =
  | "starting"
  | "running"
  | "pause-requested"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed"
  | "interrupted";

/** Durable host projection of a run. It is status, not a replayable execution stack. */
export interface RunLifecycle {
  readonly agentName?: string;
  readonly recoverableInvocation?: import("./run-state").RecoverableRunInvocation;
  /** Resolved only when the run's native connection matches the opening agent. */
  readonly launchApproval?: {
    readonly profileId: string;
    readonly mode: import("./mcp").ApprovalMode;
  };
  /** Model selected at native startup; absent on legacy runs. */
  readonly model?: string;
  /** Set by the runner after admission, separate from the server-generated message and run IDs. */
  readonly submissionId?: string;
  /** Exact initiating user message, used to scope selected-input audit to this run. */
  readonly startMessageId?: string;
  /** Exact terminal assistant identity for owner-bound scheduled result retrieval. */
  readonly endMessageId?: string;
  /** Storage generation; rejects draft files from an earlier committed boundary. */
  readonly checkpointRevision?: string;
  readonly version: 1;
  readonly runId: RunId;
  readonly status: RunLifecycleStatus;
  readonly phase: "model" | "tool";
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly content?: string;
  readonly thinking?: string;
  readonly metrics?: RunMetrics;
  readonly error?: string;
}

/** One pending tool round. A dispatched call without a saved result is uncertain. */
export interface ToolExecutionCheckpoint {
  readonly version: 1;
  readonly runId: RunId;
  readonly assistant: ChatMessage;
  readonly dispatched: readonly string[];
  readonly results: readonly ChatMessage[];
}

/** Derived model context; never replaces the original conversation messages. */
export interface ContextCheckpoint {
  /** Older user messages are represented by the handoff; absent in legacy checkpoints. */
  readonly retainedUserMessageIds?: readonly string[];
  readonly version: 1;
  readonly throughMessageId: string;
  readonly summary: string;
  readonly createdAt: string;
}

export type SessionEventSource =
  | "kernel"
  | "model"
  | "tool"
  | "plugin"
  | "host";

export interface SessionEvent<TPayload = unknown> {
  readonly version: 1;
  readonly seq: number;
  readonly time: string;
  readonly sessionId: SessionId;
  readonly runId: RunId;
  readonly source: SessionEventSource;
  readonly type: string;
  readonly payload: TPayload;
  readonly previousHash: string | null;
  readonly hash: string;
}

export interface NewSessionEvent<TPayload = unknown> {
  readonly sessionId: SessionId;
  readonly runId: RunId;
  readonly source: SessionEventSource;
  readonly type: string;
  readonly payload: TPayload;
}
