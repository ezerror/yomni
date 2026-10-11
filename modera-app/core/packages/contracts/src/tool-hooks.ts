import type { ToolCall } from "./session";
import type { ToolContext } from "./plugins";

export interface ToolHookRequest {
  readonly call: ToolCall;
  readonly context: ToolContext;
}

/** Final serialized result, including denied, invalid and failed calls. */
export interface ToolHookResult extends ToolHookRequest {
  readonly content: string;
}

/** Ordered cross-tool policy. Hook IDs are local to their plugin. */
export interface ToolHookContribution {
  readonly id: string;
  readonly order?: number;
  readonly toolNames?: readonly string[];
  /** False or a reason denies the call; this never bypasses host approval. */
  readonly guard?: (
    request: ToolHookRequest,
  ) => Promise<boolean | string | void>;
  /** Read-only final observation; failure cannot replace a tool result. */
  readonly result?: (event: ToolHookResult) => Promise<void>;
}
