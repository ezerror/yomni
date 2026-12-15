import type { SessionId, RunId, ToolCall } from "./session";

export type ApprovalMode = "ask" | "smart" | "full";

export interface McpServerConfig {
  readonly enabled?: boolean | undefined;
  readonly id: string;
  readonly name: string;
  readonly transport?: "http" | "stdio" | "sse" | undefined;
  readonly oauth?:
    | {
        readonly clientId?: string | undefined;
        readonly scopes?: readonly string[] | undefined;
        readonly callbackPort?: number | undefined;
      }
    | undefined;
  readonly url?: string | undefined;
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly cwd?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly toolTimeoutMs?: number | undefined;
}
export interface McpServerStatus extends McpServerConfig {
  readonly toolProvider?: {
    readonly owner: string;
    readonly service: string;
    readonly toolIds: readonly string[];
  };
  readonly authState?: "signed-in" | "signed-out" | "authorizing";
  readonly enabledSource?: "default" | "global" | "project" | "overlay";
  readonly projectOverride?: boolean | null;
  readonly state: "disconnected" | "connecting" | "connected" | "error";
  readonly onDemand?: true;
  readonly tools: readonly string[];
  readonly error?: string;
}
export interface ToolApprovalRequest {
  readonly rememberVersion?: true;
  readonly rememberTarget?: string;
  readonly rememberKind?: "workspace" | "exact" | "origin" | "command" | "tool";
  readonly rememberScope?: "project" | "session";
  readonly title: string;
  readonly id: string;
  readonly sessionId: SessionId;
  readonly runId: RunId;
  readonly call: ToolCall;
}

export interface RememberedToolApproval {
  readonly kind?: ToolApprovalRequest["rememberKind"] | "legacy";
  readonly target?: string;
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly scope: "project" | "session";
  readonly scopeId: string;
}
