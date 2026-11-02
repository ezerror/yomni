import type {
  AgentConnection,
  AgentRuntime,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
  StartRunInput,
  ToolContext,
} from "@anypal/contracts";

export interface ThreadBinding {
  /** Last turn whose completion was confirmed and persisted by PAL. */
  lastTurnId?: string;
  adapterState?: unknown;
  threadId: string;
  lastMessageId: string;
  pending?: boolean;
}
export interface RuntimePorts {
  inspectImage?(bytes: Buffer): Promise<boolean>;
  imageTask?: {
    references: readonly string[];
    progress?: (
      phase: string,
      threadId: string,
      turnId: string,
      detail?: string,
    ) => Promise<void>;
  };
  approvalMode?(): import("@anypal/contracts").ApprovalMode;
  image?(id: string): Promise<{ path: string; mimeType: string; data: string }>;
  file?(
    id: string,
  ): Promise<{ path: string; mimeType: string; name: string; size: number }>;
  mcpServers?(
    context: ToolContext,
  ): Promise<readonly import("@anypal/contracts").McpServerConfig[]>;
  load(sessionId: string): Promise<ThreadBinding | undefined>;
  save(sessionId: string, binding: ThreadBinding): Promise<void>;
  approve(input: unknown, context: ToolContext): Promise<boolean>;
}
/** Domain operations only. Wire protocols never escape an adapter. */
export interface ConnectionAdapter {
  descriptor: ConnectionAdapterDescriptor;
  inspect(connection: AgentConnection): Promise<ConnectionInspection>;
  runtime(
    connection: AgentConnection,
    input: StartRunInput,
    ports: RuntimePorts,
  ): AgentRuntime;
  login?(connection: AgentConnection): Promise<void>;
  logout?(connection: AgentConnection): Promise<void>;
  cancelLogin?(id: string): Promise<void>;
  close?(): void;
}
