import type {
  Conversation,
  ConversationPatch,
  ConversationSummary,
  RunId,
  SessionId,
} from "./session";
import type { HostResult } from "./host-result";
import type {
  DiscoverModelsInput,
  ModelProfile,
  RunEvent,
  RunSnapshot,
  SaveModelProfileInput,
  StartedRun,
  StartRunInput,
} from "./models";
import type {
  McpServerConfig,
  McpServerStatus,
  ToolApprovalRequest,
} from "./mcp";

export interface DesktopApi {
  readonly storage: {
    read(): Promise<import("./storage").StorageSnapshot>;
    refresh(): Promise<import("./storage").StorageSnapshot>;
  };
  readonly connectors: import("./connectors").ConnectorsApi;
  readonly executors: {
    list(
      projectId: string,
    ): Promise<
      HostResult<import("./conversation-executors").ConversationExecutorCatalog>
    >;
  };
  readonly browserGuests: {
    attach(id: string, contents: number): Promise<void>;
    list(): Promise<import("./web-preview").BrowserGuestSnapshot>;
    onChanged(
      listener: (
        snapshot: import("./web-preview").BrowserGuestSnapshot,
      ) => void,
    ): () => void;
  };
  readonly publicHost: import("./public-interactions").PublicHostViewApi;
  readonly userAccounts: import("./user-accounts").UserAccountsApi;
  readonly updates: import("./app-update").AppUpdateApi;
  readonly desktopShell: {
    setUnreadCount(count: number): Promise<void>;
    closeState(): Promise<{ open: boolean; tray: boolean }>;
    closeChoice(
      choice: "cancel" | "tray" | "exit",
      remember: boolean,
    ): Promise<void>;
    onCloseRequest(listener: () => void): () => void;
  };
  readonly notifications: import("./notifications").NotificationsDesktopApi;
  readonly composer: {
    browserAnnotationAction(
      value: import("./web-preview").BrowserAnnotationAction,
    ): Promise<boolean>;
    onBrowserAnnotation(
      listener: (value: import("./web-preview").BrowserAnnotationDraft) => void,
    ): () => void;
    completeBrowserAnnotation(
      requestId: string,
      accepted: boolean,
    ): Promise<void>;
    onFileAttachment(
      listener: (value: {
        projectId: string;
        sessionId?: string;
        sourcePath: string;
        attachment: import("./session").Attachment;
      }) => void,
    ): () => void;
    list(projectId: string): Promise<
      readonly (import("./composer").ComposerContributionDescriptor & {
        owner: string;
      })[]
    >;
    call(input: {
      projectId: string;
      sessionId?: string;
      requestId?: string;
      id: string;
      operation: "search" | "execute" | "resolve" | "submit";
      request: import("./composer").ComposerRequest;
    }): Promise<
      | import("./composer").ComposerSearchResult
      | import("./composer").ComposerResolvedContext
      | readonly import("./composer").ComposerEdit[]
      | { sessionId: string; runId: string }
      | undefined
    >;
    cancel(requestId: string): Promise<void>;
  };
  readonly attachments: {
    localImage(
      projectId: string,
      sessionId: string,
      path: string,
    ): Promise<string | null>;
    extract(id: string): Promise<import("./session").AttachmentExtraction>;
    resolve(
      ids: readonly string[],
    ): Promise<readonly import("./session").Attachment[]>;
    thumbnail(id: string): Promise<string | null>;
    preview(id: string): Promise<string | null>;
    pick(): Promise<readonly import("./session").Attachment[]>;
    upload(
      files: readonly {
        name: string;
        bytes: Uint8Array;
        mimeType?: string;
        previewText?: string;
      }[],
    ): Promise<readonly import("./session").Attachment[]>;
  };
  readonly panelMenu: {
    prepare(): Promise<void>;
    state(): Promise<{ id: number; request: PanelMenuRequest | null }>;
    onChanged(
      listener: (state: {
        id: number;
        request: PanelMenuRequest | null;
      }) => void,
    ): () => void;
    fit(id: number, height: number): Promise<void>;
    choose(id: number, action: string | null): Promise<void>;
    show(request: PanelMenuRequest, owner?: string): Promise<string | null>;
    action(id: number, action: string): Promise<void>;
    update(id: number, owner: string, request: PanelMenuRequest): Promise<void>;
    onAction(
      listener: (event: { id: number; owner?: string; action: string }) => void,
    ): () => void;
    dismiss(owner: string): Promise<void>;
  };
  readonly surfaces: import("./plugin-surface").PluginSurfaceApi;
  readonly plugins: {
    readonly fileAccess: {
      list(
        owner: string,
        projectId: string,
      ): Promise<readonly { id: string; path: string; write: boolean }[]>;
      choose(owner: string, projectId: string, write: boolean): Promise<void>;
      remove(owner: string, id: string): Promise<void>;
    };
    readonly market: import("./plugin-market").PluginMarketApi;
    readonly revisions: {
      prepare(input: {
        sources: import("./plugin-revisions").RevisionFiles;
        parent?: string;
      }): Promise<HostResult<import("./plugin-revisions").PluginRevision>>;
      list(
        pluginId: string,
      ): Promise<HostResult<import("./plugin-revisions").PluginRevision[]>>;
      install(revisionId: string): Promise<HostResult<void>>;
      replace(revisionId: string): Promise<HostResult<void>>;
      preview(
        revisionId: string,
      ): Promise<
        HostResult<import("./plugin-revisions").RevisionPreview | null>
      >;
      previews(
        revisionId: string,
      ): Promise<HostResult<import("./plugin-revisions").RevisionPreview[]>>;
    };
    backgroundTasks(): Promise<readonly import("./plugins").BackgroundTask[]>;
    backgroundFailures(): Promise<
      readonly import("./plugins").BackgroundTaskFailure[]
    >;
    dismissBackgroundFailure(id: string): Promise<void>;
    settings(
      projectId: string | null,
      sessionId?: string,
    ): Promise<readonly import("./plugin-settings").PluginSettingsDescriptor[]>;
    config(
      id: string,
      projectId: string | null,
      sessionId?: string,
    ): Promise<HostResult<import("./plugin-config").PluginConfigSnapshot>>;
    saveConfig(
      input: import("./plugin-config").PluginConfigUpdate,
    ): Promise<HostResult<void>>;
    uiList(
      projectId: string,
      sessionId?: string,
    ): Promise<readonly import("./plugin-ui").PluginUiDescriptor[]>;
    hostCommandExecute(
      input: (
        | {
            id: "pal.files.open";
            input: import("./file-navigation").OpenFileInput;
          }
        | { id: "pal.host.browser.open"; input: { url: string } }
      ) & {
        locale?: string;
        projectId: string;
        sessionId: string;
      },
    ): Promise<{ opened: boolean }>;
    defaultProviders(
      projectId: string,
      sessionId?: string,
    ): Promise<readonly import("./plugin-providers").PluginProviderSnapshot[]>;
    providerApprovals(
      projectId: string,
      sessionId?: string,
    ): Promise<readonly import("./plugin-providers").ProviderDelegationGrant[]>;
    revokeProviderApproval(input: {
      id: string;
      projectId: string;
      sessionId?: string;
    }): Promise<void>;
    setDefaultProvider(input: {
      capability: string;
      version: number;
      provider?: string;
      projectId: string;
      sessionId?: string;
    }): Promise<void>;
    commandList(
      projectId: string,
      sessionId?: string,
    ): Promise<readonly import("./plugins").PluginCommandDescriptor[]>;
    commandExecute(input: {
      id: string;
      projectId: string;
      sessionId: string;
    }): Promise<void>;
    workbenches(
      projectId: string,
      sessionId?: string,
    ): Promise<
      readonly (import("./plugin-ui").PluginUiDescriptor & {
        readonly scopeProjectId: string;
      })[]
    >;
    toolSlotOpen(input: {
      sessionId: string;
      locale: string;
      phase: "approval" | "result";
      callId: string;
    }): Promise<{ token: string }>;
    workspaceSlotCall(input: {
      projectId: string;
      sessionId?: string;
      locale: string;
      request: import("./plugin-slots").PluginSlotRequest;
    }): Promise<unknown>;
    toolSlotCall(
      token: string,
      input:
        | import("./plugin-slots").PluginSlotRequest
        | { operation: "close" },
    ): Promise<unknown>;
    hostPanelOpen(request: import("./plugin-ui").PluginUiRequest): Promise<{
      token: string;
      slot: string;
      projectId: string;
      workspacePath?: string;
      view: import("./plugin-ui").PluginUiView;
    }>;
    hostPanelCall(
      token: string,
      operation:
        | "pal.command.execute"
        | "slots"
        | "suspend"
        | "resume"
        | "close"
        | "document-open"
        | "document-release"
        | "document-gesture"
        | "terminal-attach"
        | "web-command"
        | "web-layout"
        | "web-capture"
        | "settings-open"
        | "conversation-open"
        | "snapshot"
        | "action"
        | "read-asset"
        | "save-file"
        | "pal.command.isAvailable"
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
    hostRenderer(input: { id: string; projectId: string }): Promise<string>;
    uiCommand(
      request: import("./plugin-ui").PluginUiRequest,
      id: string,
      input: unknown,
    ): Promise<unknown>;
    uiRequest(
      request: import("./plugin-ui").PluginUiRequest,
    ): Promise<import("./plugin-ui").PluginUiView>;
    uiUnmount(request: import("./plugin-ui").PluginUiRequest): Promise<void>;
    roleTaskCatalog(
      request: import("./plugin-ui").PluginUiRequest,
    ): Promise<readonly { id: string; name: string; description: string }[]>;
    startRoleTask(
      request: import("./plugin-ui").PluginUiRequest,
      input: Parameters<
        NonNullable<
          import("./plugin-ui").PluginUiContribution["roleTasks"]
        >["start"]
      >[0],
      draftBinding?: import("./plugin-surface").NativeComposerDraftBinding,
    ): Promise<import("./plugin-surface").NativeConversationReceipt>;
    onUiChanged(
      listener: (event: import("./plugin-ui").PluginUiChange) => void,
    ): () => void;
    importSkill(
      defaultPath?: string,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<HostResult<void>>;
    list(
      projectId: string | null,
      sessionId?: string,
      options?: { refresh?: boolean },
    ): Promise<{
      plugins: readonly import("./plugins").PluginStatus[];
      errors: readonly { id: string; message: string }[];
      configurationDiagnostics?: readonly {
        level: "default" | "global" | "project" | "overlay";
        severity: "error" | "warning";
        message: string;
      }[];
    }>;
    themeBackground(id: string, projectId: string): Promise<string | null>;
    hostInjection(
      id: string,
      projectId: string,
    ): Promise<{ script?: string; stylesheet?: string }>;
    importDirectory(): Promise<HostResult<void>>;
    prepareEnable(
      id: string,
      projectId: string | null,
      enabled: boolean | null,
      sessionId?: string,
    ): Promise<
      HostResult<{
        token: string;
        manifest: import("./plugins").PluginManifest;
      }>
    >;
    setEnabled(
      id: string,
      projectId: string | null,
      enabled: boolean | null,
      token?: string,
      sessionId?: string,
    ): Promise<HostResult<void>>;
    remove(id: string): Promise<HostResult<void>>;
    reimportChangedId(id: string): Promise<HostResult<string>>;
    translations(
      projectId: string,
    ): Promise<readonly import("./plugins").TranslationContribution[]>;
  };
  readonly ssh: import("./ssh").SshApi;
  readonly projects: {
    onChanged(listener: () => void): () => void;
    openers(
      projectId: string,
    ): Promise<readonly { id: string; label: string }[]>;
    openWith(id: string, opener: string): Promise<void>;
    reveal(id: string): Promise<void>;
    relocate(id: string): Promise<HostResult<boolean>>;
    list(): Promise<import("./projects").ProjectSnapshot>;
    importDirectory(): Promise<void>;
    createDirectory(name: string): Promise<void>;
    select(id: string): Promise<HostResult<void>>;
    rename(id: string, name: string): Promise<HostResult<void>>;
    remove(id: string): Promise<HostResult<void>>;
  };
  readonly tools: {
    setLoadingMode(
      ids: readonly string[],
      mode: import("./tool-settings").ToolLoadingMode | null,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<void>;
    settings(
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<import("./tool-settings").ToolSettingsSnapshot>;
    setEnabled(
      ids: readonly string[],
      enabled: boolean | null,
      owner: boolean,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<void>;
  };
  readonly mcp: {
    login(
      id: string,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<void>;
    cancelLogin(id: string): Promise<void>;
    logout(id: string): Promise<void>;
    importConfigs(source: string): Promise<void>;
    list(
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<readonly McpServerStatus[]>;
    save(
      input: Omit<McpServerConfig, "id"> & { readonly id?: string },
    ): Promise<void>;
    connect(
      id: string,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<void>;
    disconnect(
      id: string,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<void>;
    setEnabled(
      id: string,
      enabled: boolean | null,
      scope?: import("./plugin-config").ConfigurationScope,
    ): Promise<void>;
    remove(id: string): Promise<void>;
  };
  readonly approvals: {
    mode(): Promise<import("./mcp").ApprovalMode>;
    setMode(mode: import("./mcp").ApprovalMode): Promise<void>;
    list(): Promise<readonly ToolApprovalRequest[]>;
    resolve(id: string, allow: boolean, remember?: boolean): Promise<void>;
    remembered(): Promise<readonly import("./mcp").RememberedToolApproval[]>;
    revoke(id: string): Promise<void>;
  };
  readonly app: {
    linkPreview(url: string): Promise<{
      url: string;
      site: string;
      title: string;
      description: string;
      image?: string;
    }>;
    setZoom(factor: number): Promise<void>;
    getVersion(): Promise<string>;
    setTheme(theme: "system" | "light" | "dark"): Promise<void>;
    onPluginThemeRequest(
      listener: (theme: "system" | "light" | "dark") => void,
    ): () => void;
  };
  readonly conversations: {
    onChanged(
      listener: (change: {
        sessionId: string;
        projectId: string;
        deleted: boolean;
      }) => void,
    ): () => void;
    workspace(
      projectId: string,
      sessionId?: string,
    ): Promise<HostResult<import("./projects").ConversationWorkspace>>;
    setBookmark(
      id: SessionId,
      projectId: string,
      messageId: string,
      bookmarked: boolean,
    ): Promise<void>;
    previewMessageDeletion(
      id: SessionId,
      projectId: string,
      messageId: string,
    ): Promise<
      HostResult<{
        messageIds: string[];
        attachmentIds: string[];
        revision: string;
        includesRecovery: boolean;
      }>
    >;
    deleteMessageTurn(
      id: SessionId,
      projectId: string,
      messageId: string,
      revision: string,
    ): Promise<HostResult<void>>;
    fork(
      id: SessionId,
      projectId: string,
      messageId: string,
      editContent?: string,
    ): Promise<Conversation>;
    clearQueuedInputs(
      id: SessionId,
      projectId: string,
      expectedIds: readonly string[],
      expectedContents?: readonly string[],
    ): Promise<HostResult<void>>;
    changeQueuedInput(
      id: SessionId,
      projectId: string,
      messageId: string,
      change: { content: string } | { remove: true } | { move: "up" | "down" },
    ): Promise<HostResult<void>>;
    list(
      projectId: string,
    ): Promise<HostResult<readonly ConversationSummary[]>>;
    search(
      projectIds: readonly string[],
      query: string,
    ): Promise<
      HostResult<readonly import("./session").ConversationSearchResult[]>
    >;
    /** Allocates an unsaved draft; the first user message commits it. */
    create(
      projectId: string | null,
      options?: { hidden?: boolean },
    ): Promise<HostResult<Conversation>>;
    get(id: SessionId): Promise<HostResult<Conversation | null>>;
    update(
      id: SessionId,
      patch: ConversationPatch,
    ): Promise<HostResult<Conversation>>;
    delete(
      id: SessionId,
      forgetDerivedData?: boolean,
    ): Promise<HostResult<void>>;
  };
  readonly connections: import("./connections").ConnectionsApi;
  readonly vendorAccounts: {
    list(): Promise<
      readonly import("./vendor-accounts").VendorAccountProvider[]
    >;
    start(vendorId: string): Promise<{ loginId: string }>;
    respond(loginId: string, promptId: string, value: string): Promise<void>;
    cancel(loginId: string): Promise<void>;
    remove(accountId: string): Promise<void>;
    refresh(
      accountId: string,
    ): Promise<import("./vendor-accounts").VendorAccount>;
    setModels(
      accountId: string,
      modelIds: readonly string[],
    ): Promise<import("./vendor-accounts").VendorAccount>;
    setEnabled(
      accountId: string,
      enabled: boolean,
    ): Promise<import("./vendor-accounts").VendorAccount>;
    onEvent(
      listener: (event: import("./vendor-accounts").VendorLoginEvent) => void,
    ): () => void;
  };
  readonly models: {
    localEmbeddings(): Promise<
      readonly {
        id: string;
        label: string;
        size: string;
        dimension?: number;
        sizeBytes?: number;
        installed: boolean;
        enabled: boolean;
        installing: boolean;
      }[]
    >;
    installLocalEmbedding(model: string): Promise<void>;
    setLocalEmbeddingEnabled(model: string, enabled: boolean): Promise<void>;
    setEnabled(profileId: string, enabled: boolean): Promise<ModelProfile>;
    deleteProfile(profileId: string): Promise<void>;
    duplicateProfile(profileId: string, name: string): Promise<ModelProfile>;
    catalog(): Promise<import("./model-configuration").ModelCatalogSnapshot>;
    refreshCatalog(): Promise<
      import("./model-configuration").ModelCatalogSnapshot
    >;
    test(
      input: DiscoverModelsInput & { model: string },
    ): Promise<import("./model-configuration").ModelTestResult>;
    listProfiles(): Promise<readonly ModelProfile[]>;
    saveProfile(input: SaveModelProfileInput): Promise<ModelProfile>;
    discoverModels(input: DiscoverModelsInput): Promise<readonly string[]>;
  };
  readonly runs: {
    timing(input: {
      phase: string;
      traceId: string;
      sessionId?: string;
      elapsedMs?: number;
    }): Promise<HostResult<void>>;
    interruptWithQueued(
      input: Omit<StartRunInput, "content" | "attachmentIds"> & {
        messageId: string;
      },
    ): Promise<HostResult<StartedRun>>;
    retryQueued(
      input: Omit<StartRunInput, "content" | "attachmentIds">,
    ): Promise<HostResult<StartedRun>>;
    steerQueued(input: {
      runId: RunId;
      sessionId: SessionId;
      projectId: string;
      messageId: string;
    }): Promise<HostResult<void>>;
    list(): Promise<HostResult<readonly RunSnapshot[]>>;
    enqueue(input: {
      runId: RunId;
      sessionId: SessionId;
      projectId: string;
      content: string;
      attachmentIds?: readonly string[];
      timing?: "after-turn" | "steer";
    }): Promise<HostResult<void>>;
    start(
      input: StartRunInput,
      draftBinding?: import("./plugin-surface").NativeComposerDraftBinding,
    ): Promise<HostResult<StartedRun>>;
    cancel(runId: RunId): Promise<HostResult<boolean>>;
    continueWithoutWorkspace(runId: RunId): Promise<HostResult<boolean>>;
    onEvent(listener: (event: RunEvent) => void): () => void;
  };
  readonly network: {
    snapshot(): Promise<import("./network-proxy").NetworkProxySnapshot>;
    save(
      settings: import("./network-proxy").NetworkProxySettings,
    ): Promise<import("./network-proxy").NetworkProxySettings>;
    test(
      settings: import("./network-proxy").NetworkProxySettings,
    ): Promise<import("./network-proxy").NetworkProxyTestResult>;
  };
}

export interface PanelMenuRequest {
  tabList?: {
    activeId: string;
    searchLabel: string;
    emptyLabel: string;
    closeLabel: string;
  };
  /** Host-resolved submenu edge; request input does not control this value. */
  submenuSide?: "left" | "right";
  variant?: "context" | "dropdown";
  width?: number;
  /** Maximum menu surface height in CSS pixels, with scrolling. */
  maxHeight?: number;
  tokens?: Record<string, string>;
  x: number;
  y: number;
  items: {
    id: string;
    label: string;
    disabled?: boolean;
    separator?: boolean;
    icon?: "globe" | "file" | "terminal" | "box" | "folder" | "git-diff";
    /** Passive image; the icon remains the fallback when loading fails. */
    image?: string;
    children?: { id: string; label: string; disabled?: boolean }[];
    controls?: {
      /** Stepper: decrease, increase, and optional reset; actions leave the menu open. */
      value: string;
      buttons: { id: string; label: string; disabled?: boolean }[];
    };
  }[];
}
