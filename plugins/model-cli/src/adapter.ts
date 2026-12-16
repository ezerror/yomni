import type {
  AgentConnection,
  AgentRuntime,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
  StartRunInput,
  ToolCall,
  ToolContext,
} from "@yomni/contracts";
import type { CliResetOutcome } from "@yomni/contracts/model-cli";
import type { CliVersionMaintenanceDefinition } from "./cli-maintenance";

export interface ThreadBinding {
  /** Submitted history prefix and the run that produced the native thread's latest output. */
  historyHash?: string;
  runId?: string;
  /** Last turn whose terminal state was confirmed and persisted by Yomni. */
  lastTurnId?: string;
  requireSameThread?: true;
  /** Digest of the original native location and workspace source, when known. */
  nativeWorkspaceKey?: string;
  /** Turn acknowledged by Codex whose terminal state is still unconfirmed. */
  pendingTurnId?: string;
  /** Only the latest paginated Codex turn can be edited in place. */
  codexEdit?: {
    prefixHash: string;
    retained: { lastTurnId: string; lastMessageId: string; historyHash: string; runId?: string } | null;
  };
  /** Written before thread/revert. A retry must verify the retained tail, never revert again. */
  codexRewind?: { beforeTurnId: string };
  /** Root assistant transcript UUID, distinct from the API message and result IDs. */
  claudeEntryId?: string;
  /** Keep one immutable fork point even when the replacement is edited again. */
  claudeEdit?: {
    prefixHash: string;
    retained: {
      threadId: string; claudeEntryId: string; lastMessageId: string; historyHash: string; runId?: string;
    };
  };
  adapterState?: unknown;
  nativeRoot?: string;
  threadId: string;
  lastMessageId: string;
  pending?: boolean;
  codexApproval?: import("./adapters/codex-permissions").CodexApproval;
}
export interface RuntimePorts {
  nativeThreads?: import("./cli-ownership").NativeThreadOwners;
  codexThreads?: import("./codex-thread-ownership").CodexThreadOwners;
  ask?: import("./protocols/native-questions").AskNative;
  diagnostic?(event: import("@yomni/contracts").DiagnosticEvent, sessionId: string): void;
  historyInputBudget?: number;
  apiRoute?: import("./api-harness").ApiCliRoute;
  hostTools?: import("./protocols/host-tool-gateway").HostToolEndpoint;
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
  approvalMode?(): import("@yomni/contracts").ApprovalMode;
  codexWindowsSandbox?: () => Promise<import("./adapters/codex-permissions").CodexWindowsSandbox | undefined>;
  prepareCodexSandbox?: (
    home: string | undefined,
    mode: import("./adapters/codex-permissions").CodexWindowsSandbox | undefined,
    request: import("@yomni/contracts").ModelRequest,
    useRpc: import("./adapters/codex-sandbox-setup").CodexSandboxConnection,
  ) => Promise<void>;
  image?(id: string): Promise<{ path: string; mimeType: string; data: string }>;
  file?(
    id: string,
  ): Promise<{ path: string; mimeType: string; name: string; size: number }>;
  mcpServers?(
    context: ToolContext,
  ): Promise<readonly import("@yomni/contracts").McpServerConfig[]>;
  load(sessionId: string): Promise<ThreadBinding | undefined>;
  save(sessionId: string, binding: ThreadBinding): Promise<void>;
  /** Compare the durable record with pending before restoring. A write can
   * fail after commit. Once dispatch begins, require a native receipt. */
  restoreUnsent?(sessionId: string, pending: ThreadBinding, previous?: ThreadBinding): Promise<void>;
  approve(input: unknown, context: ToolContext, call?: Pick<ToolCall, "id" | "name">): Promise<boolean>;
}
/** Domain operations only. Wire protocols never escape an adapter. */
export interface ConnectionAdapter {
  readonly listings?: import("./model-listings").ModelListings | undefined;
  descriptor: ConnectionAdapterDescriptor;
  subscription?(connection: AgentConnection, model: string, reasoning: StartRunInput["selection"]["reasoningEffort"]): Promise<import("@yomni/model-transport").ModelAdapter>;
  versionMaintenance?: CliVersionMaintenanceDefinition;
  inspect(connection: AgentConnection, workspace?: string, purpose?: "model-options"): Promise<ConnectionInspection>;
  redeemResetCredit?(connection: AgentConnection, token: string): Promise<CliResetOutcome>;
  invalidateAccount?(id: string): void;
  harnessModels?(executable: string): Promise<ConnectionInspection["models"]>;
  refreshHarnessModels?(): void;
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
