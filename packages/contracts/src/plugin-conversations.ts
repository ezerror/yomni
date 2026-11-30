import type { ConversationPatch, SessionId } from "./session";

export const CONVERSATION_OWNER = "yomni.app-conversations";
export const CONVERSATION_READ = `${CONVERSATION_OWNER}.read`;
export const CONVERSATION_WRITE = `${CONVERSATION_OWNER}.write`;

/** The same public read and write contracts are consumed by the desktop shell and plugins. */
export const CONVERSATION_CATALOG_CONTRACT = {
  contract: "yomni.conversations.catalog",
  apiVersion: 1,
} as const;
export const CONVERSATION_OPERATIONS_CONTRACT = {
  contract: "yomni.conversations.operations",
  apiVersion: 1,
} as const;

/** Invalidates previously read data after a successful durable save. Read get/list again. */
export interface ConversationCatalogEvent {
  readonly sessionId: SessionId;
  readonly projectId?: string;
  readonly deleted: boolean;
}
export interface ConversationTarget {
  readonly id: string;
  readonly projectId?: string;
}
export interface ConversationProjectQuery {
  readonly projectId?: string;
}
export interface ConversationSearchQuery {
  readonly projectIds: readonly string[];
  readonly query: string;
  readonly messagesPerConversation?: number;
}
/** Uses the caller's bound session and project. An empty query lists recent questions. */
export interface ConversationUserMessageSearchInput {
  readonly sessionId: string;
  readonly query: string;
  readonly offset?: number;
}
export interface ConversationUserMessageSearchPage {
  readonly hits: readonly {
    readonly messageId: string;
    readonly excerpt: string;
    readonly createdAt: string;
  }[];
  /** Continuation offset for the same session and query. */
  readonly nextOffset?: number;
}
export interface ConversationWorkspaceQuery extends ConversationProjectQuery {
  readonly sessionId?: string;
}
export interface ConversationMessageTarget extends ConversationTarget {
  readonly projectId?: string;
  readonly messageId: string;
}
export interface ConversationCreateInput extends ConversationProjectQuery {
  readonly hidden?: boolean;
}
export interface ConversationUpdateInput {
  readonly id: string;
  readonly patch: ConversationPatch;
}
export interface ConversationRemoveInput {
  readonly id: string;
  readonly forgetDerivedData?: boolean;
}
export interface ConversationBookmarkInput extends ConversationMessageTarget {
  readonly bookmarked: boolean;
}
export interface ConversationDeleteTurnInput extends ConversationMessageTarget {
  readonly revision: string;
}
export interface ConversationForkInput extends ConversationMessageTarget {
  readonly editContent?: string;
}
export interface ConversationClearQueueInput extends ConversationTarget {
  readonly projectId?: string;
  readonly expectedIds: readonly string[];
  readonly expectedContents?: readonly string[];
}
export interface ConversationChangeQueuedInput
  extends ConversationMessageTarget {
  readonly change:
    | { readonly content: string }
    | { readonly remove: true }
    | { readonly move: "up" | "down" };
}
