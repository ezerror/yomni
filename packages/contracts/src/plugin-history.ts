import type { ToolContext } from "./plugins";

/** Display provenance only; never role configuration or an execution authority. */
export interface ConversationActor {
  readonly name: string;
  readonly kind: "role" | "delegate";
}

export type HistoryCommand =
  | { readonly action: "conversations"; readonly cursor?: string }
  | {
      readonly action: "conversation";
      readonly sessionId: string;
      readonly cursor?: string;
    }
  | {
      readonly action: "search";
      readonly query: string;
      readonly cursor?: string;
    }
  | {
      readonly action: "attachment";
      readonly sessionId: string;
      readonly messageId: string;
      readonly attachmentId: string;
    }
  | {
      readonly action: "material";
      readonly attachmentId: string;
      readonly mode?: "metadata";
    }
  | {
      readonly action: "read";
      readonly sessionId: string;
      readonly messageId: string;
      readonly offset?: number;
    };

export interface HistoryConversationCatalog {
  readonly conversations: readonly {
    readonly id: string;
    readonly title: string;
    readonly updatedAt: string;
  }[];
  readonly nextCursor: string | null;
  readonly historical: true;
}

/** Bounded text parts, not executable/provider-native history. Consume all pages before importing. */
export interface HistoryConversationPage {
  readonly actor?: ConversationActor;
  readonly run?: Pick<
    import("./session").RunLifecycle,
    "startMessageId" | "status"
  > & { readonly model?: string };
  readonly branchedFrom?: {
    readonly sessionId: string;
    readonly messageId: string;
    readonly inheritedUserMessageIds: readonly string[];
  };
  readonly sessionId: string;
  readonly title: string;
  readonly revision: string;
  readonly messages: readonly {
    readonly id: string;
    readonly role: "user" | "assistant" | "tool";
    readonly outcome?: import("./session").ChatMessage["outcome"];
    readonly model?: string;
    readonly text: string;
    readonly inputText?: string;
    readonly inputTruncated?: boolean;
    readonly createdAt: string;
    readonly offset: number;
    readonly nextOffset: number | null;
    readonly toolCallId?: string;
    readonly tools?: readonly {
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }[];
    readonly attachments?: readonly import("./session").Attachment[];
  }[];
  readonly nextCursor: string | null;
  readonly historical: true;
}

/** Read-only history. Project scope always comes from the calling context. */
export interface PluginHistoryApi {
  execute(command: HistoryCommand, context: ToolContext): Promise<unknown>;
}

/** Host adapter only. PluginContext receives execute, never this ownership entry point. */
export interface PluginHistoryHost extends PluginHistoryApi {
  executeOwned?(
    owner: string,
    command: HistoryCommand,
    context: ToolContext,
  ): Promise<unknown>;
}
