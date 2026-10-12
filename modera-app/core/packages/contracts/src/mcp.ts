import type { SessionId, RunId, ToolCall } from "./session";

export type ApprovalMode = "ask" | "smart" | "full";

export interface McpServerConfig {
  readonly enabled?: boolean;
  readonly id: string;
  readonly name: string;
  readonly url: string;
}
export interface McpServerStatus extends McpServerConfig {
  readonly enabledSource?: "default" | "global" | "project" | "overlay";
  readonly projectOverride?: boolean | null;
  readonly state: "disconnected" | "connecting" | "connected" | "error";
  readonly tools: readonly string[];
  readonly error?: string;
}
export interface ToolApprovalRequest {
  readonly rememberScope?: "project" | "session";
  readonly title: string;
  readonly id: string;
  readonly sessionId: SessionId;
  readonly runId: RunId;
  readonly call: ToolCall;
}

export interface RememberedToolApproval {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly scope: "project" | "session";
  readonly scopeId: string;
}
