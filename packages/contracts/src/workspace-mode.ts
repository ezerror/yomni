import type { ModelProfile, ModelSelection } from "./models";
import type { ConversationExecutorRef } from "./conversation-executors";

export const WORKSPACE_MODE_KIND = "pal.app-shell.workspace-mode";
export const WORKSPACE_MODE_SLOT = "pal.app-shell.workspace-modes";

/** Presentation/defaults only. Execution authority comes from the host's saved binding. */
export interface WorkspaceModeContext {
  readonly key: string;
  readonly executor?: ConversationExecutorRef | undefined;
  readonly defaultSelection?: ModelSelection | undefined;
  /** Renderer-owned action for the standard New shortcut; it must use declared plugin commands. */
  readonly newConversation?: (() => void | Promise<void>) | undefined;
}

export interface NativeConversationPresentation<TNode = unknown> {
  readonly title?: string | undefined;
  readonly icon?: TNode | undefined;
  readonly headerActions?: TNode | undefined;
  readonly welcomeActions?: TNode | undefined;
  readonly welcomeIcon?: TNode | undefined;
  readonly executor?: ConversationExecutorRef | undefined;
  readonly defaultSelection?: ModelSelection | undefined;
  readonly contextKey?: string | undefined;
  readonly hidden?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly showProjectSelector?: boolean | undefined;
  readonly showSourceBadge?: boolean | undefined;
  readonly showMetrics?: boolean | undefined;
  readonly showWelcomeContributions?: boolean | undefined;
  readonly className?: string | undefined;
}

export interface WorkspaceModeSnapshot {
  readonly accountKey: string;
  readonly projectId: string;
  readonly sessionId?: string | undefined;
  readonly locale: string;
  readonly view: "conversation" | "settings" | "workbench";
  readonly selection: ModelSelection;
  /** Public selection metadata only; addresses, request headers and credentials are removed. */
  readonly models: readonly ModelProfile[];
  readonly conversation?: import("./session").ConversationSummary | undefined;
  readonly context?: WorkspaceModeContext | undefined;
}

/** Same trusted UI-module lifecycle as existing host renderers. TNode is the host framework's node. */
export interface PluginWorkspaceModeProps<TNode = unknown> {
  readonly api: {
    readonly signal: AbortSignal;
    readonly command: {
      execute<T = unknown>(id: string, input: unknown): Promise<T>;
    };
    openConversation(sessionId: string): Promise<void>;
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
  renderNativeConversation(
    options?: NativeConversationPresentation<TNode>,
  ): TNode;
}
