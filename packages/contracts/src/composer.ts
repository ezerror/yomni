import type { PluginPermission, ToolContext } from "./plugins";

/** Host-owned edits; plugins never receive composer DOM or mutable draft state. */
export type ComposerEdit =
  | { readonly type: "insertText"; readonly text: string }
  /** Persist an explicitly invoked command's result as a visible assistant message. */
  | { readonly type: "appendMessage"; readonly text: string }
  | { readonly type: "attach"; readonly attachmentIds: readonly string[] }
  | { readonly type: "configure"; readonly uiId: string }
  | { readonly type: "context"; readonly reference: ComposerContextReference };

export interface ComposerContextReference {
  readonly providerId: string;
  readonly resourceId: string;
  readonly title: string;
  readonly revision?: string;
}

/** A pinned reference represented by the workbench's compiled graph context. */
export interface ComposerConsumedReference {
  readonly providerId: string;
  readonly resourceId: string;
  readonly revision: string;
}

export interface ComposerContributionDescriptor {
  /** Globally namespaced with the owning plugin ID. */
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly kind: "command" | "mentionProvider" | "action" | "attachmentHandler";
  readonly aliases?: readonly string[];
  /** Project-scoped environment configuration, rendered by the host. */
  readonly configurationUiId?: string;
  /** Opt-in submission routing for new native conversations only. */
  readonly handlesSubmit?: boolean;
  readonly mimeTypes?: readonly string[];
  /** Host captures mono 16 kHz PCM WAV; only this action receives the recording. */
  readonly audioInput?: { readonly maxDurationSeconds: number };
}

export interface ComposerRequest {
  readonly locale: string;
  readonly query: string;
  readonly cursor?: string;
  readonly resourceId?: string;
  readonly attachmentId?: string;
  readonly audio?: { readonly mimeType: "audio/wav"; readonly base64: string };
  /** Host-owned incremental audio session. Chunk calls are ordered and backpressured. */
  readonly audioSession?: {
    readonly id: string;
    readonly operation: "chunk" | "close";
    readonly sequence?: number;
  };
  readonly audioTask?: "transcribe" | "polish";
  readonly selection?: import("./models").ModelSelection;
  readonly attachmentIds?: readonly string[];
  readonly contextMode?: "compiled";
  readonly contextInput?: string;
}

export interface ComposerCandidate {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
}

export interface ComposerSearchResult {
  readonly items: readonly ComposerCandidate[];
  readonly nextCursor?: string;
}

export interface ComposerResolvedContext {
  readonly text: string;
  readonly revision?: string;
  readonly truncated: boolean;
  /** Same-provider pinned sources already represented by this resolved body. */
  readonly consumedReferences?: readonly ComposerConsumedReference[];
}

/** A plugin may prepare a workspace before a new conversation starts. */
export interface ComposerWorkspacePreparation {
  plan(
    context: ToolContext,
  ): Promise<{ title: string; completedTitle: string } | undefined>;
  prepare(
    context: ToolContext,
    report: (update: { label: string; detail?: string }) => Promise<void>,
  ): Promise<{ resourceId: string; path: string }>;
}

export interface ComposerContribution extends ComposerContributionDescriptor {
  /** Environment ownership stays with the plugin; the host coordinates startup. */
  readonly workspacePreparation?: ComposerWorkspacePreparation;
  /** Undefined leaves the ordinary host send pipeline in charge. */
  submit?(
    request: ComposerRequest,
    context: ToolContext,
  ): Promise<{ sessionId: string; runId: string } | undefined>;
  readonly requiredPermissions: readonly PluginPermission[];
  search?(
    request: ComposerRequest,
    context: ToolContext,
  ): Promise<ComposerSearchResult>;
  execute?(
    request: ComposerRequest,
    context: ToolContext,
  ): Promise<readonly ComposerEdit[]>;
  /** Re-resolve at send time to catch missing resources and revision changes. */
  resolve?(
    request: ComposerRequest,
    context: ToolContext,
  ): Promise<ComposerResolvedContext>;
}

/** Ordinary input coordination and producer services. All callbacks remain in their producer. */
export const COMPOSER_QUERY_CONTRACT = {
  contract: "yomni.composer.query",
  apiVersion: 1,
  transport: "clone",
} as const;
export const COMPOSER_OPERATIONS_CONTRACT = {
  contract: "yomni.composer.operations",
  apiVersion: 1,
  transport: "clone",
} as const;
export const COMPOSER_SOURCE_CONTRACT = {
  contract: "yomni.composer.source",
  apiVersion: 1,
  transport: "clone",
} as const;
export interface ComposerSourceDefinition
  extends ComposerContributionDescriptor {
  readonly requiredPermissions: readonly PluginPermission[];
}
export interface ComposerSourceCatalog {
  readonly revision: string;
  readonly definitions: readonly ComposerSourceDefinition[];
}
export type ComposerOperation = "search" | "execute" | "resolve" | "submit";
export interface ComposerOperationResults {
  search: ComposerSearchResult;
  execute: readonly ComposerEdit[];
  resolve: ComposerResolvedContext;
  submit: { sessionId: string; runId: string } | undefined;
}
export interface ComposerInvocation<
  Operation extends ComposerOperation = ComposerOperation,
> {
  readonly id: string;
  readonly operation: Operation;
  readonly request: ComposerRequest;
  readonly requestId?: string;
}
export interface ComposerSourceInvocation extends ComposerInvocation {
  readonly revision: string;
  readonly context: {
    readonly operationId: string;
    readonly workspacePath?: string;
  };
}
export type ComposerOwnedDescriptor = ComposerContributionDescriptor & {
  readonly owner: string;
};
