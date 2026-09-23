import type { ToolContext } from "./plugins";

export type HistoryCommand =
  | { readonly action: "search"; readonly query: string; readonly cursor?: string }
  | { readonly action: "read"; readonly sessionId: string; readonly messageId: string; readonly offset?: number };

/** Read-only history. Project scope always comes from the calling context. */
export interface PluginHistoryApi {
  execute(command: HistoryCommand, context: ToolContext): Promise<unknown>;
}
