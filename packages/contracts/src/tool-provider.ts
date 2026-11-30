import type { ToolContext, ToolDefinition, ToolInputPreview } from "./plugins";

export const TOOL_PROVIDER_CONTRACT = {
  contract: "yomni.tools.provider",
  apiVersion: 1,
  transport: "reference",
} as const;
export const TOOL_AUTHORIZATIONS_CONTRACT = {
  contract: "yomni.tools.authorizations",
  apiVersion: 1,
  transport: "reference",
} as const;
export const TOOL_AUTHORIZATION_PERMISSION = "yomni.agent-tools.authorize";
export type ToolAuthorizationPhase =
  | "validate"
  | "prepare"
  | "execute"
  | "preview"
  | "resultAvailable";
export interface ToolAuthorizationClaim {
  readonly authorization: string;
  readonly phase: ToolAuthorizationPhase;
  readonly tool: string;
  readonly revision: string;
  readonly context: ToolProviderContext;
  readonly input?: unknown;
  readonly preparedId?: string;
  readonly approvalVersion?: string;
}
export interface ToolAuthorizationGrant {
  readonly signal: AbortSignal;
  readonly permissionBudget: readonly string[];
  readonly readOnly: boolean;
}
/** Signals and progress handlers are supplied by the receiving service, never by model input. */
export type ToolProviderContext = Omit<
  ToolContext,
  "signal" | "reportProgress"
>;
export interface ToolProviderRequest {
  readonly authorization: string;
  readonly tool: string;
  readonly context: ToolProviderContext;
  readonly revision: string;
}
export interface ToolProviderCatalog {
  readonly revision: string;
  readonly definitions: readonly ToolDefinition[];
}
export interface ToolProviderValidationRequest extends ToolProviderRequest {
  readonly input?: unknown;
}
export interface ToolProviderValidation {
  readonly definition: ToolDefinition;
  readonly available: boolean;
  readonly workspaceEffects?: boolean;
  readonly resultFormat?: "text";
}
export interface ToolProviderPrepareRequest extends ToolProviderRequest {
  readonly input: unknown;
  /** Original execution lifetime, independent of the short prepare RPC. Can only shorten ownership. */
  readonly lifetime: AbortSignal;
}
export interface ToolProviderPreparation {
  readonly id: string;
  readonly input: unknown;
  readonly preview: unknown;
  readonly restartSafeApproval?: string;
  readonly approvalVersion?: string;
  readonly approvalSignal?: AbortSignal;
  readonly executionTimeoutMs?: number;
}
export interface ToolProviderExecuteRequest extends ToolProviderRequest {
  readonly preparedId: string;
  readonly approvalVersion?: string;
}
export type ToolProviderExecutionEvent =
  | { readonly type: "progress"; readonly message: string }
  | { readonly type: "result"; readonly value: unknown };
export interface ToolProviderPreviewRequest extends ToolProviderRequest {
  readonly delta: string;
  readonly reset?: boolean;
}
export type ToolProviderPreview = ToolInputPreview | undefined;

/** Convention used by the producer. Consumers discover the actual reference from metadata. */
export function toolProviderServiceId(owner: string): string {
  return `${owner}.tools`;
}

/** Tool policies and final observations use separate permission boundaries. */
export const TOOL_GUARDS_CONTRACT = {
  contract: "yomni.tools.guards",
  apiVersion: 1,
  transport: "reference",
} as const;
export const TOOL_RESULTS_CONTRACT = {
  contract: "yomni.tools.results",
  apiVersion: 1,
  transport: "reference",
} as const;
export interface ToolHookDefinition {
  readonly id: string;
  readonly order?: number;
  readonly toolNames?: readonly string[];
}
export interface ToolHookCatalog {
  readonly revision: string;
  readonly hooks: readonly ToolHookDefinition[];
}
export interface ToolHookInvocation {
  readonly revision: string;
  readonly id: string;
  readonly call: import("./session").ToolCall;
  readonly context: ToolProviderContext;
  readonly lifetime: AbortSignal;
  readonly content?: string;
}
