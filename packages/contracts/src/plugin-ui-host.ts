/** Native presentation operations for declared plugin UI contributions. */
export interface PluginUiHostApi {
  terminalSignal?(token: string, input:
    | { kind: "parsed"; id: string; cursor: number }
    | { kind: "motion"; id: string; data: string }
  ): void;
  browserAnnotationAction(input: {
    projectId?: string;
    sessionId?: string;
    pageId: string;
    commentId: string;
    action: "edit";
  }): Promise<boolean>;
  onFileAttachment(
    listener: (value: {
      projectId?: string;
      sessionId?: string;
      sourcePath: string;
      attachment: import("./session").Attachment;
    }) => void,
  ): () => void;
  slotCall(input: {
    slot: string;
    projectId?: string | undefined;
    sessionId?: string | undefined;
    locale: string;
    request: import("./plugin-slots").PluginSlotRequest;
  }): Promise<unknown>;
  toolSlotOpen(input: {
    sessionId: string;
    locale: string;
    phase: "approval" | "result";
    callId: string;
  }): Promise<{ token: string }>;
  workspaceSlotCall(input: {
    projectId?: string;
    sessionId?: string;
    locale: string;
    request: import("./plugin-slots").PluginSlotRequest;
  }): Promise<unknown>;
  toolSlotCall(
    token: string,
    input: import("./plugin-slots").PluginSlotRequest | { operation: "close" },
  ): Promise<unknown>;
  hostPanelOpen(request: import("./plugin-ui").PluginUiRequest & {
    preparation?: { owner: string; projectId: string; version: number };
  }, onResourcesAdmitted?: () => void): Promise<{
    token: string;
    slot: string;
    slotId?: string;
    projectId?: string;
    workspacePath?: string;
    preparedCommands?: readonly string[];
    view: import("./plugin-ui").PluginUiView;
  }>;
  hostPanelCall(
    token: string,
    operation:
      | "yomni.command.execute"
      | "services.call"
      | "services.open"
      | "services.next"
      | "services.close"
      | "slots"
      | "suspend"
      | "resume"
      | "close"
      | "document-open"
      | "document-release"
      | "document-gesture"
      | "terminal-attach"
      | "terminal-write"
      | "terminal-acknowledge"
      | "web-command"
      | "web-layout"
      | "web-capture"
      | "settings-open"
      | "conversation-open"
      | "native-models"
      | "native-request"
      | "native-pick-workspace"
      | "snapshot"
      | "action"
      | "read-asset"
      | "save-file"
      | "yomni.command.isAvailable"
      | "providers",
    input?: unknown,
  ): Promise<unknown>;
  onHostPanelTerminal(
    listener: (event: {
      token: string;
      output?: import("./terminal").TerminalOutputEvent;
      exit?: import("./terminal").TerminalExitEvent;
    }) => void,
  ): () => void;
  onHostPanelWeb(
    listener: (event: {
      token: string;
      state: import("./web-preview").WebPreviewState;
    }) => void,
  ): () => void;
  hostRenderer(input: { id: string; projectId?: string; presentation?: "message" }): Promise<string>;
  uiCommand(
    request: import("./plugin-ui").PluginUiRequest,
    id: string,
    input: unknown,
  ): Promise<unknown>;
  uiRequest(
    request: import("./plugin-ui").PluginUiRequest,
  ): Promise<import("./plugin-ui").PluginUiView>;
  uiUnmount(request: import("./plugin-ui").PluginUiRequest): Promise<void>;
}
