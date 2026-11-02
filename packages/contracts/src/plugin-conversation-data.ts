/** Public conversation read model; project association is optional. */
export interface PluginConversationSnapshot {
  readonly cursor: number;
  readonly sessionId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly run?: {
    readonly status: import("./session").RunLifecycleStatus;
    readonly phase: "model" | "tool";
    readonly startedAt: string;
    readonly updatedAt: string;
    readonly model?: string;
    readonly metrics?: import("./session").RunMetrics;
  };
  readonly messages: readonly PluginConversationMessage[];
  readonly totalMessages: number;
}

export interface PluginConversationMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "tool";
  readonly createdAt: string;
  readonly text: string;
  readonly outcome?: import("./session").ChatMessage["outcome"];
  readonly toolCallId?: string;
  readonly tool?: string;
  readonly tools?: readonly { id: string; name: string }[];
  readonly metrics?: import("./session").RunMetrics;
  readonly changes?: readonly import("./run-changes").RunChangesSummary[];
}

/** Event payloads deliberately omit prompts, tool input and tool output. */
export interface PluginConversationEvent {
  readonly cursor: number;
  readonly projectId?: string;
  readonly sessionId: string;
  /** Absent when a child conversation is created before its first run. */
  readonly runId?: string;
  readonly type:
    | import("./models").RunEvent["type"]
    | "agent.created"
    | "agent.error";
  readonly occurredAt: string;
  readonly tool?: string;
  readonly deltaLength?: number;
  readonly metrics?: import("./session").RunMetrics;
  readonly failed?: boolean;
  readonly agentName?: string;
  readonly parentSessionId?: string;
}

export interface PluginConversationEventsPage {
  readonly cursor: number;
  readonly reset: boolean;
  readonly events: readonly PluginConversationEvent[];
}
