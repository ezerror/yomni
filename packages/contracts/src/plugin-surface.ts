import type { PluginUiRequest, PluginUiView } from "./plugin-ui";
import type { ReasoningEffort } from "./models";
export interface NativeConversationReceipt {
  sessionId: string;
  runId: string;
  messageId: string;
}
export interface NativeComposerDraftInput {
  workspaceKey: string;
  draftId: string;
  revision: number;
}
export interface NativeComposerDraftSlot {
  draftId: string;
  revision: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}
/** Closed set for opaque workbench frames; never an IPC channel or arbitrary method name. */
export type ComposerWorkbenchCall =
  | { kind: "ready" | "snapshot" }
  | { kind: "action"; id: string; value?: string }
  | { kind: "focusDraft"; input: NativeComposerDraftInput }
  | {
      kind: "focusMessage";
      messageId: string;
      sessionId?: string;
      mode?: "open" | "select";
    }
  | { kind: "requestConversation"; input: NativeConversationInput }
  | {
      kind: "uploadMaterials";
      files: readonly { name: string; bytes: Uint8Array }[];
    }
  | { kind: "resolveMaterials"; ids: readonly string[] }
  | { kind: "extractMaterial"; id: string }
  | {
      kind: "extractAttachment";
      sessionId: string;
      messageId: string;
      attachmentId: string;
    };
export interface NativeComposerDraftBinding extends NativeComposerDraftInput {
  projectId?: string;
  workbenchId: string;
  surfaceId: string;
  reference: import("./composer").ComposerContextReference;
  consumedReferences?: readonly import("./composer").ComposerConsumedReference[];
}
export interface NativeConversationInput {
  workspaceKey: string;
  canvasId?: string;
  content: string;
  hidden?: boolean;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  /** A directory selected through the host picker for this workbench view. */
  workspacePath?: string;
  /** Per-run Codex execution boundary, subject to host confirmation. */
  workspaceGuard?: "ask" | "allow";
  contextInput?: string;
  references: readonly import("./composer").ComposerContextReference[];
  sourceMaterial?: { id: string; revision: string };
}
export interface NativeConversationRequest extends NativeConversationInput {
  requestId: string;
  projectId?: string;
  workbenchId: string;
}
/** Current native transcript projection. Read-only; never an execution input. */
export interface ConversationViewState {
  actor?: import("./plugin-history").ConversationActor;
  run?: Pick<import("./session").RunLifecycle, "startMessageId" | "status"> & {
    readonly model?: string;
  };
  sessionId: string;
  messages: readonly {
    id: string;
    role: "user" | "assistant" | "tool";
    text: string;
    model?: string;
    truncated?: boolean;
    outcome?: import("./session").ChatMessage["outcome"];
  }[];
  live?: { text: string; thinking: string; runId: string };
  omittedMessages: number;
}
/** Read-only presentation data; no prompts, tool arguments, credentials or execution authority. */
export interface ConversationStageState {
  phase:
    | "idle"
    | "thinking"
    | "responding"
    | "tools"
    | "waiting"
    | "completed"
    | "cancelled"
    | "failed";
  runId: string | null;
  tools: readonly { id: string; name: string; title: string }[];
  theme: "light" | "dark";
}

/**
 * Optional projectResources prop of a project-bound host panel. Leases share
 * compute resources only within one window, account, project, renderer and
 * code revision. Never store a port, credentials or session state here.
 * Release on unmount. Closing the panel also releases outstanding leases.
 */
export interface PluginPanelResources {
  acquire<T>(key: string, create: () => { value: T; dispose(): void }): {
    readonly value: T;
    release(): void;
  };
}

export interface PluginSurfaceSnapshot {
  /** Initial presentation hint from restore preparation, never an execution grant. */
  readonly preparedCommands?: readonly string[];
  /** Native stage visibility; Electron child views do not reliably change document.hidden. */
  visible?: boolean;
  stage?: ConversationStageState;
  conversation?: ConversationViewState;
  locale: string;
  slot: string;
  /** Concrete destination when this view was opened from a named slot. */
  slotId?: string;
  view: PluginUiView;
  /** Host-owned presentation state; plugins may render against it but cannot change it. */
  theme?: PluginSurfaceTheme;
}
export interface PluginSurfaceTheme {
  pluginId?: string;
  mode: "light" | "dark";
  accent: string;
  colors: NonNullable<PluginSurfaceBounds["colors"]>;
  components?: import("./plugins").PluginThemeDefinition["components"];
}
/** The guest cannot choose a plugin, session, tool call or IPC channel. */
import type { PublicCapabilitiesApi } from "./public-interactions";
export interface PluginFrontendApi extends PublicCapabilitiesApi {
  /** Call a service alias declared in this plugin's manifest through the current surface scope. */
  services: import("./frontend-services").FrontendServiceTransport;
  providers: import("./plugin-providers").PluginProvidersApi;
  slots: import("./plugin-slots").PluginSlotsApi;
  command: {
    /** Advisory, source-bound check; does not grant permission or reserve a provider. */
    isAvailable(id: string): Promise<boolean>;
    /** Recheck availability after registration, enablement or authorization changes. */
    onChanged(listener: () => void): () => void;
    /** Input and result are data; the host binds owner, workspace and request. */
    execute<T = unknown>(id: string, input: unknown): Promise<T>;
  };
  context: {
    get(): Promise<PluginFrontendContext>;
    /** Receives an initial snapshot and later changes; returns cleanup. */
    subscribe(listener: (context: PluginFrontendContext) => void): () => void;
  };
  /** Public labels and identifiers of enabled host models; no credentials or endpoints. */
  listModels(): Promise<
    readonly {
      id: string;
      name: string;
      provider: string;
      vision: boolean;
      efforts: readonly ReasoningEffort[];
      defaultEffort: ReasoningEffort;
      agentRuntime?: string;
    }[]
  >;
  /** Select a local execution directory using the host's system dialog. */
  pickWorkspaceDirectory(): Promise<string | null>;
  /** Request a new standard native conversation using the host's current model and execution controls. */
  requestConversation(
    input: NativeConversationInput,
  ): Promise<NativeConversationReceipt>;
  /** Bind host input to an existing unsent node; no session creation or execution. */
  focusComposerDraft(input: NativeComposerDraftInput): Promise<void>;
  /** Presentation-only input slot inside an opaque native-composer workbench frame. */
  layoutComposerDraft(slot: NativeComposerDraftSlot | null): Promise<void>;
  /** Host-owned independent materials. Requires a conversation workbench with history.read and storage.write. */
  materials: {
    upload(
      files: readonly { name: string; bytes: Uint8Array }[],
    ): Promise<readonly import("./session").Attachment[]>;
    resolve(
      ids: readonly string[],
    ): Promise<readonly import("./session").Attachment[]>;
    extract(id: string): Promise<import("./session").AttachmentExtraction>;
  };
  /** Opens this plugin's settings; `plugin-details:<installed-plugin-id>` opens plugin details. Host pages use `host-<section>`; `host-models-embedding` opens the embedding models tab. */
  openSettings(page?: string): Promise<void>;
  /** User navigation from a panel or workbench; the host validates project scope. */
  openConversation(sessionId: string, messageId?: string): Promise<void>;
  /** Focus a saved native message. "select" follows an already open detail panel without opening it. */
  focusConversationMessage(
    messageId: string,
    sessionId?: string,
    mode?: "open" | "select",
  ): Promise<void>;
  /** Read a native attachment only through its saved message provenance; requires history.read. */
  extractConversationAttachment(
    sessionId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<import("./session").AttachmentExtraction>;
  ready(): Promise<void>;
  settings: import("./plugin-settings").PluginSettingsApi;
  openPanel(id: string, resource?: string): Promise<void>;
  /** Route a workspace-relative file to the active file-viewing plugin. */
  openFile(path: string): Promise<void>;
  /** Write-only host clipboard access; no clipboard read authority. */
  copyText(text: string): Promise<void>;
  webPreview: import("./web-preview").WebPreviewApi;
  terminal: import("./terminal").TerminalApi;
  onChanged(listener: () => void): () => void;
  /** Fires only when the host commits a new theme; registration returns a disposer. */
  onThemeChanged(listener: (theme: PluginSurfaceTheme) => void): () => void;
  snapshot(): Promise<PluginSurfaceSnapshot>;
  action(id: string, value?: string): Promise<PluginSurfaceSnapshot>;
}

export interface PluginFrontendContext {
  readonly active: boolean;
  readonly revision: number;
  readonly project: { readonly id: string };
  readonly session: { readonly id: string } | null;
  readonly workspace: { readonly path: string } | null;
}
export interface PluginSurfaceBounds {
  themePluginId?: string | undefined;
  components?:
    | import("./plugins").PluginThemeDefinition["components"]
    | undefined;
  mode?: "light" | "dark" | undefined;
  accent?: string | undefined;
  colors?:
    | Readonly<{
        page?: string | undefined;
        card?: string | undefined;
        control?: string | undefined;
        ink?: string | undefined;
        muted?: string | undefined;
        line?: string | undefined;
        soft?: string | undefined;
        sidebar?: string | undefined;
        sidebarActive?: string | undefined;
        project?: string | undefined;
        chatTint?: string | undefined;
        thinking?: string | undefined;
        tool?: string | undefined;
        settings?: string | undefined;
      }>
    | undefined;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}
export interface PluginResizeGuideBounds {
  accent?: string | undefined;
  x: number;
  y: number;
  height: number;
}
export interface PluginSurfaceApi {
  switchPanel(id: string, request: PluginUiRequest): Promise<string>;
  suspendPanel(id: string): Promise<void>;
  composerWorkbenchCall(
    id: string,
    call: ComposerWorkbenchCall,
  ): Promise<unknown>;
  commitComposerDraft(
    binding: NativeComposerDraftBinding,
    started: { sessionId: string; runId: string },
  ): Promise<NativeConversationReceipt>;
  composerDraftReceipt(
    binding: NativeComposerDraftBinding,
  ): Promise<
    { revision: number; receipt?: NativeConversationReceipt } | undefined
  >;
  onFrontendChanged(listener: (id: string) => void): () => void;
  onFocusComposerDraft(
    listener: (binding: NativeComposerDraftBinding) => void,
  ): () => void;
  onConversationRequest(
    listener: (request: NativeConversationRequest) => void,
  ): () => void;
  claimConversationRequest(requestId: string): Promise<void>;
  completeConversationRequest(
    requestId: string,
    error?: string,
    started?: { sessionId: string; runId: string },
  ): Promise<void>;
  /** Deliver files dropped on the host's empty workbench to its declared material action. */
  importMaterials(request: {
    id: string;
    projectId?: string;
    locale: string;
    files: readonly { name: string; bytes: Uint8Array }[];
  }): Promise<void>;
  onFocusConversationMessage(
    listener: (value: {
      projectId?: string;
      sessionId: string;
      messageId: string;
      mode?: "open" | "select";
    }) => void,
  ): () => void;
  updateConversation(id: string, state: ConversationViewState): Promise<void>;
  rebindConversation(id: string, sessionId: string): Promise<void>;
  onOpenConversation(
    listener: (value: {
      projectId: string;
      sessionId: string;
      messageId?: string;
      panel?: { id: string; resource?: string };
    }) => void,
  ): () => void;
  stageDocument(request: { id: string; projectId: string }): Promise<string>;
  document(html: string): Promise<string>;
  releaseDocument(url: string): Promise<void>;
  onOpenSettings(
    listener: (value: { id: string; page: string }) => void,
  ): () => void;
  onOpenPanel(
    listener: (value: {
      id: string;
      projectId?: string;
      sessionId: string;
      title: string;
      resource?: string;
      /** Resolved workspace for matching a file resource to an existing tab. */
      workspacePath?: string;
      nativeSurfaceId?: string;
      split?: import("./plugin-panels").PluginPanelSplitSource & { requestId: string };
    }) => void,
  ): () => void;
  resolvePanelPlacement?(requestId: string, placed: boolean): Promise<void>;
  onPageScope(
    listener: (value: { requestId: string; projectId: string }) => void,
  ): () => void;
  resolvePageScope(requestId: string, sessionId: string): Promise<void>;
  onClosePanel(
    listener: (value: {
      id: string;
      sessionId: string;
      resource?: string;
    }) => void,
  ): () => void;
  onClosed(listener: (id: string) => void): () => void;
  mount(
    request:
      | PluginUiRequest
      | import("./plugin-settings").PluginSettingsRequest,
  ): Promise<string>;
  layout(id: string, bounds: PluginSurfaceBounds): Promise<void>;
  updateStage(id: string, state: ConversationStageState): Promise<void>;
  resizeGuide(bounds: PluginResizeGuideBounds | null): void;
  close(id: string): Promise<void>;
}

/** Read-only current-conversation presentation. Never contains tool arguments or authority. */
export interface ConversationStagePresentation {
  contextId: string;
  locale: string;
  placement: "immersive" | "sidebar";
  composerHeight: number;
  visible: boolean;
  state: ConversationStageState;
  activity: readonly {
    id: string;
    kind: "user" | "thinking" | "progress" | "tool" | "error";
    text: string;
  }[];
  results: readonly { id: string; text: string }[];
  completionId: string | null;
}
