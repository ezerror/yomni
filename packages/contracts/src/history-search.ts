import type { ConversationRecordSnapshot } from "./conversation-records";

export const HISTORY_SEARCH_CONTRACT = {
  contract: "yomni.conversations.search",
  apiVersion: 1,
} as const;
export type HistorySearchDocument = Pick<
  ConversationRecordSnapshot,
  "id" | "projectId" | "updatedAt" | "deletedAt" | "messages"
>;
export interface HistorySearchPage {
  readonly indexed: boolean;
  readonly generation: string;
  readonly hits: readonly {
    readonly sessionId: string;
    readonly messageId: string;
  }[];
  readonly nextOffset: number | null;
}
