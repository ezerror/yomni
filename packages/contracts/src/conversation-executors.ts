import type {
  DelegateDefinition,
  DelegateExecution,
} from "./plugin-delegation";

/** A provider-owned definition, resolved again at the first-message commit boundary. */
export interface ConversationExecutorRef {
  readonly source: string;
  readonly id: string;
}
export interface ConversationExecutorItem {
  readonly id: string;
  readonly name: string;
  readonly icon?:
    | "bot"
    | "code"
    | "compass"
    | "book"
    | "sparkles"
    | "users"
    | undefined;
  readonly description?: string | undefined;
  readonly kind: "default" | "agent" | "team";
}
export interface ConversationExecutorDefinition
  extends ConversationExecutorItem {
  readonly revision: string;
  /** Defaults to fixed. Conversation mode lets the caller choose the primary model per turn. */
  readonly modelPolicy?: "fixed" | "conversation" | undefined;
  /** Snapshot is the default; latest resolves this same provider reference at each new run. */
  readonly policyMode?: "snapshot" | "latest" | undefined;
  readonly role?: DelegateDefinition | undefined;
  readonly members?: readonly DelegateDefinition[] | undefined;
}
export interface ConversationExecutorCatalog {
  readonly items: readonly (ConversationExecutorItem & {
    readonly reference: ConversationExecutorRef;
  })[];
  readonly managers: readonly {
    readonly source: string;
    readonly title: string;
    readonly panelId?: string;
    /** Owning plugin's settings page; resolved by the host, never a supplied owner ID. */
    readonly settingsId?: string;
  }[];
  readonly unavailable: readonly string[];
}
export interface ConversationExecutorResolutionInput {
  readonly reference: ConversationExecutorRef;
  readonly projectId?: string;
  /** May only repeat the calling context's host-bound session. */
  readonly sessionId?: string;
}
export interface ConversationExecutorResolutionResult {
  readonly owner: string;
  readonly definition: ConversationExecutorDefinition;
}
/** Host-resolved policy, committed with the first user message and retained on follow-ups. */
export interface ConversationExecutionBinding {
  readonly reference: ConversationExecutorRef;
  readonly owner: string;
  readonly name: string;
  readonly kind: "agent" | "team";
  readonly icon?: import("./plugin-delegation").AgentIcon;
  readonly revision: string;
  readonly modelPolicy?: "fixed" | "conversation" | undefined;
  readonly policyMode?: "snapshot" | "latest" | undefined;
  readonly execution: DelegateExecution;
  readonly members: readonly (DelegateDefinition & {
    readonly tools: readonly string[];
  })[];
}
export const EXECUTOR_CATALOG_CONTRACT = {
  contract: "yomni.conversations.executors",
  apiVersion: 1,
} as const;
/** Sources publish data through the ordinary service registry. */
export const EXECUTOR_SOURCE_CONTRACT = {
  contract: "yomni.executors.source",
  apiVersion: 1,
} as const;
export const EXECUTOR_READ_PERMISSION = "yomni.executors.read";
export interface ConversationExecutorSourceCatalog {
  readonly title: string;
  readonly settings?: boolean;
  readonly panelId?: string;
  readonly items: readonly ConversationExecutorItem[];
}
export const EXECUTOR_SOURCE_SLOT = "yomni.app-executors.sources";
export const WELCOME_SLOTS = [
  "yomni.conversation.welcome.hero",
  "yomni.conversation.welcome.context",
  "yomni.conversation.welcome.body",
] as const;
