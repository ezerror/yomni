import type { ModelProfile, ModelSelection } from "./models";
import type { ConversationExecutorRef } from "./conversation-executors";

export const WORKSPACE_MODE_KIND = "yomni.app-shell.workspace-mode";
export const WORKSPACE_MODE_SLOT = "yomni.app-shell.workspace-modes";

/** Host-selected target; the resolver reads ownership through its ordinary public services. */
export interface WorkspaceConversationResolutionInput {
  readonly projectId?: string | undefined;
  readonly sessionId: string;
}

/** A match claims only the contribution that registered this resolver. */
export interface WorkspaceConversationResolutionMatch {
  readonly contextKey?: string | undefined;
}

export type WorkspaceConversationResolutionResult =
  WorkspaceConversationResolutionMatch | null;

/** Optional content fields on a workspace-mode contribution; slot and kind remain version 1. */
export interface WorkspaceModeConversationRouting {
  /** Keep this shared mode's navigation alongside project navigation. */
  readonly sidebarSection?: true | undefined;
  /** A declared read-only command admitted by this contribution's commands list. */
  readonly resolveConversation?: string | undefined;
  /** The ordinary project mode handles conversations unclaimed by other sources. */
  readonly conversationSource?: "project" | undefined;
}

/** Ephemeral host resolution for this mode, never persisted onto conversation data. */
export interface WorkspaceModeNavigation
  extends WorkspaceConversationResolutionInput,
    WorkspaceConversationResolutionMatch {
  readonly id: number;
}

/** Presentation/defaults only. Execution authority comes from the host's saved binding. */
export interface WorkspaceModeContext {
  readonly key: string;
  readonly executor?: ConversationExecutorRef | undefined;
  readonly defaultSelection?: ModelSelection | undefined;
  /** Renderer-owned action for the standard New shortcut; it must use declared plugin commands. */
  readonly newConversation?: (() => void | Promise<void>) | undefined;
  /** Materialize a mode-owned draft only when a session is needed. */
  readonly createConversation?: (() => Promise<string>) | undefined;
}

export interface NativeConversationPresentation<TNode = unknown> {
  readonly title?: string | undefined;
  readonly icon?: TNode | undefined;
  readonly headerActions?: TNode | undefined;
  readonly welcomeActions?: TNode | undefined;
  readonly welcomeIcon?: TNode | undefined;
  /** null omits the welcome heading while preserving the header title. */
  readonly welcomeTitle?: string | null | undefined;
  readonly executor?: ConversationExecutorRef | undefined;
  readonly defaultSelection?: ModelSelection | undefined;
  readonly contextKey?: string | undefined;
  readonly hidden?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly showProjectSelector?: boolean | undefined;
  /** Controls plugin-contributed conversation header actions; defaults to visible. */
  readonly showHeaderContributions?: boolean | undefined;
  readonly showSourceBadge?: boolean | undefined;
  readonly showMetrics?: boolean | undefined;
  readonly showWelcomeContributions?: boolean | undefined;
  readonly className?: string | undefined;
}

/** Mode-owned data with the same native conversation controls as project mode. */
export interface NativeConversationListPresentation {
  readonly scopeKey: string;
  readonly items: readonly import("./conversation-workflow").ConversationWorkflowSummary[];
  readonly activeId?: string | undefined;
  readonly managementRequest?:
    | { action: "archive" | "select" | "active"; key: number }
    | undefined;
  readonly onSelect: (id: string) => void;
  readonly onUpdate: (
    id: string,
    patch: import("./session").ConversationPatch,
  ) => Promise<void>;
  readonly onDelete: (id: string, forgetDerivedData?: boolean) => Promise<void>;
}

export interface WorkspaceModeSnapshot {
  readonly accountKey: string;
  readonly projectId?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly locale: string;
  readonly view: "conversation" | "settings" | "workbench";
  readonly selection: ModelSelection;
  /** Public selection metadata only; addresses, request headers and credentials are removed. */
  readonly models: readonly ModelProfile[];
  readonly conversation?:
    | import("./conversation-workflow").ConversationWorkflowSummary
    | undefined;
  readonly context?: WorkspaceModeContext | undefined;
  readonly navigation?: WorkspaceModeNavigation | undefined;
}

/** A mode replaces domain content while the application retains its navigation and chrome. */
export interface WorkspaceModeLayout<TNode = unknown> {
  readonly sidebar: TNode;
  readonly main: TNode;
}

/** Same trusted UI-module lifecycle as existing host renderers. TNode is the host framework's node. */
export interface PluginWorkspaceModeProps<TNode = unknown> {
  /** Inactive sections can use own commands, subscriptions and routed conversation links. Activate for drafts or custom views. */
  readonly section?: {
    readonly active: boolean;
    activate(): void;
  } | undefined;
  readonly api: {
    readonly signal: AbortSignal;
    readonly command: {
      execute<T = unknown>(id: string, input: unknown): Promise<T>;
    };
    openConversation(sessionId: string): Promise<void>;
    /** Open a local draft without creating a persisted conversation. */
    newDraft(options?: { readonly preserveInput?: boolean }): void;
    openFile(path: string): Promise<void>;
    openPanel(id: string, resource?: string): Promise<void>;
    openSettings(page?: string): void;
    onChanged(listener: () => void): () => void;
    setContext(value: WorkspaceModeContext | null): void;
    selectExecutor(value: ConversationExecutorRef | null): void;
    setDefaultSelection(value: ModelSelection | null): void;
  };
  readonly snapshot: WorkspaceModeSnapshot;
  readonly modeSwitcher: TNode;
  readonly accountFooter: TNode;
  readonly defaultLayout: TNode;
  /** Reuse the application's shell, menus, footer and resizing with mode-owned content. */
  renderLayout(content: WorkspaceModeLayout<TNode>): TNode;
  renderConversationList(options: NativeConversationListPresentation): TNode;
  renderNativeConversation(
    options?: NativeConversationPresentation<TNode>,
  ): TNode;
}
