import type { PluginCallContext } from "./plugin-lifetime";
import type { AgentPluginContributions } from "./agent-contributions";
export const PLUGIN_API_VERSION = 1 as const;

export type PluginPermission =
  | "yomni.fs.read"
  | "yomni.fs.write"
  | (string & {})
  | "yomni.desktop.windows"
  | "yomni.host.inject"
  | "yomni.prompts.read"
  | "yomni.prompts.write"
  | "yomni.plugins.manage"
  | "yomni.history.read"
  | "yomni.history.write"
  | "yomni.runs.observe"
  | "yomni.runs.interact"
  | "yomni.runs.intercept"
  | "yomni.tools.intercept"
  | "yomni.notifications.show"
  | "yomni.runs.schedule"
  | "yomni.runs.delegate"
  | "yomni.models.generate"
  | "yomni.audio.record"
  | "yomni.fs.read"
  | "yomni.fs.write"
  | "yomni.process.spawn"
  | "yomni.network.fetch"
  | "yomni.browser.control"
  | "yomni.storage.read"
  | "yomni.storage.write";

export interface PluginDependency {
  readonly id: string;
  readonly version: string;
  readonly optional?: boolean;
}

export interface PluginManifest {
  /** Declarative package composition; members retain their own runtime identities. */
  readonly bundle?: {
    readonly members: readonly {
      readonly id: string;
      readonly version: string;
      /** A production dependency shipped in this bundle's npm/offline tree. */
      readonly packageName?: string;
    }[];
  };
  /** Declarative service catalog, managed by the host independently of plugin packaging. */
  readonly connectors?: readonly import("./connectors").ConnectorDefinition[];
  readonly declarations?: import("./plugin-declarations").PluginDeclarations;
  /** Allow authorized, declared host-renderer components to mount before backend activation. */
  readonly declarativeUi?: true;
  /** Frontend-only panel; this declaration does not guarantee isolation. */
  readonly lightweight?: { readonly frontend: string };
  /** Required for project file/process plugins to operate in an SSH workspace. */
  readonly workspaceTargets?: readonly ("local" | "ssh")[];
  /** Build-generated requirements for individual host contracts. */
  readonly requiresHost?: Readonly<Record<string, number>>;
  /** Explicitly trusted code and styles running in the host renderer, not an isolated plugin surface. */
  readonly hostInjection?: {
    readonly frontend: string;
    readonly script?: string;
    readonly stylesheet?: string;
  };
  /** Declarative theme package. No selectors, CSS text or executable code. */
  readonly theme?: PluginThemeDefinition;
  /** Declared static text or dynamic prompt providers; never grants permissions. */
  readonly promptSections?: readonly PromptSectionDeclaration[];
  /** UI slots allowed during activation; undeclared slots reject the plugin. */
  readonly extensions?: readonly (
    | "yomni.ui.panel"
    | "yomni.ui.workbench"
    | "yomni.conversation.welcome.hero"
    | "yomni.conversation.welcome.context"
    | "yomni.conversation.welcome.body"
    | "yomni.conversation.before-composer"
    | "yomni.conversation.header"
    | "yomni.conversation.composer"
    | "yomni.conversation.composer.dock"
    | "yomni.sidebar.footer.action"
    | "yomni.settings.general.item"
    | "yomni.settings.theme.item"
    | "yomni.composer.environment"
    | "yomni.conversation.stage"
    | "yomni.window.overlay"
    | "yomni.tool.result"
    | "yomni.tool.approval"
    | "yomni.ui.settings"
  )[];
  /** Runtime extensions without a dedicated manifest catalog. Declaration never grants permissions. */
  readonly contributions?: readonly Exclude<
    keyof PluginContributions,
    "ui" | "tools" | "skills" | "settings" | "promptSections"
  >[];
  /** Named icon or bundled base64 PNG/WebP data URL. */
  readonly icon?: string;
  /** Optional promotional image; embedded PNG/JPEG/WebP, never a remote URL. */
  readonly banner?: string;
  readonly settings?: import("./plugin-settings").PluginSettingsDefinition;
  readonly config?: Readonly<
    Record<string, import("./plugin-config").PluginConfigField>
  >;
  /** Compiled frontend directories; no workspace files are served to a frontend. */
  readonly frontends?: Readonly<
    Record<string, { readonly root: string; readonly entry: string }>
  >;
  /** Same-origin JSON endpoints backed by this plugin's declared service aliases. */
  readonly httpRoutes?: readonly {
    readonly frontend: string;
    readonly path: string;
    readonly method: "GET" | "POST";
    readonly service: string;
    readonly operation: string;
  }[];
  /** Host React modules are only loaded for verified, app-shipped plugins. */
  readonly hostRenderers?: Readonly<
    Record<string, { readonly root: string; readonly entry: string }>
  >;
  readonly locales?: import("./localization").MetadataLocales;
  readonly kind?: "plugin" | "skill";
  readonly author?: string;
  readonly category?: string;
  readonly tools?: readonly ToolDefinition[];
  readonly skills?: readonly SkillDefinition[];
  readonly apiVersion: typeof PLUGIN_API_VERSION;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly main: string;
  readonly permissions: readonly PluginPermission[];
  /** Requested with permissions, but an absent permission provider never makes activation mandatory. */
  readonly optionalPermissions?: readonly PluginPermission[];
  readonly dependencies?: readonly PluginDependency[];
  /**
   * Services this plugin calls by local aliases and explicit contracts. Declared
   * here rather than in code so the enable page can show what a plugin asks of
   * other plugins before any of it is loaded, and so the requirements take part
   * in the manifest fingerprint that a user confirms.
   */
  readonly consumes?: Readonly<Record<string, PluginServiceRequirement>>;
  /** Contract-based services advertised before loading plugin code. */
  readonly provides?: Readonly<Record<string, ServiceContract>>;
}

export interface PluginThemeDefinition {
  readonly light?: PluginThemePalette;
  readonly dark?: PluginThemePalette;
  /** Image served from an already declared frontend root, never an external URL. */
  readonly chatBackground?: {
    readonly frontend: string;
    readonly asset: string;
  };
  readonly components: {
    readonly radius: number;
    readonly borderWidth: number;
    readonly surface: "flat" | "raised" | "glass";
  };
}

export interface PluginThemePalette {
  readonly accent: string;
  readonly page: string;
  readonly card: string;
  readonly control: string;
  readonly ink: string;
  readonly muted: string;
  readonly line: string;
  readonly soft: string;
  readonly sidebar?: string;
  readonly sidebarActive?: string;
  readonly project?: string;
  readonly chatTint?: string;
  readonly thinking?: string;
  readonly tool?: string;
  readonly settings?: string;
}

/** Declarative presentation hints. They never change tool execution or permissions. */
export interface ToolPresentation {
  icon:
    | "globe"
    | "search"
    | "file"
    | "folder"
    | "edit"
    | "terminal"
    | "list"
    | "message"
    | "mouse"
    | "camera"
    | "code"
    | "clock"
    | "keyboard"
    | "upload"
    | "arrow"
    | "tabs"
    | "close";
  tone: "blue" | "teal" | "violet" | "amber" | "rose" | "slate";
  kind:
    | "web"
    | "search"
    | "file"
    | "edit"
    | "terminal"
    | "tasks"
    | "question"
    | "browser";
  /** Ordered input keys for a compact target. */
  targets?: readonly string[];
  /** Ordered result fields; first existing field wins. Arrays/strings may use count/chars. */
  metrics?: readonly {
    path: string;
    label: string;
    labelEn?: string;
    format?: "count" | "chars" | "number" | "ms";
  }[];
}
export interface ToolDefinition {
  /** Resolved host preference, not a permission grant. Omitted declarations default to on-demand. */
  readonly loadingMode?: Exclude<
    import("./tool-settings").ToolLoadingMode,
    "off"
  >;
  /** Optional source attribution for request context statistics. */
  readonly contextCategory?: "tools" | "agents" | "mcp" | "skills";
  /** Optional change-snapshot policy only; never grants permissions or skips approval. */
  readonly workspaceEffects?: "none" | "input";
  /** Opt in only for reads independent of other calls; all other tools are barriers. */
  readonly concurrency?: "independent-read";
  readonly presentation?: ToolPresentation;
  /** Owner-scoped operations sharing a refusal within a run; not an execution lock. */
  readonly approvalGroup?: string;
  /** Public information retrieval only. Advisory unless the host verifies the shipped provider. */
  readonly publicWebRead?: "search" | "page";
  /** Advisory only. Requires a verified bundled provider and a matching active office run. */
  readonly officeApproval?: "run-file" | { readonly sessionActions: readonly string[] };
  /** Read-only operation, or the exact input.action values that only inspect state.
   * Only effective for verified bundled declarations. Does not grant capabilities. */
  readonly approvalReadOnly?: true | readonly string[];
  /** Pure user-input tools have no capability permissions and need no preceding approval dialog. */
  readonly executionKind?: "operation" | "interaction";
  readonly locales?: import("./localization").MetadataLocales;
  /** Only ASCII letters, digits and underscores, up to 64 characters. */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly requiredPermissions: readonly PluginPermission[];
}
/** Optional, non-executable presentation of arguments still being generated. */
export interface ToolInputPreview {
  readonly path?: string;
  readonly text?: string;
  readonly added?: number;
  readonly removed?: number;
  /** Bounded, presentation-only data for the owning tool's live renderer. */
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface ToolContext extends PluginCallContext {
  /** Optional execution progress; never changes tool results or permissions. */
  readonly reportProgress?: (message: string) => Promise<void>;
  /** Currently available host tool versions, keyed by tool ID. */
  readonly toolVersions?: Readonly<Record<string, string>>;
  /** Current user message, bound by the runtime; never supplied through tool arguments. */
  readonly userMessage?: { readonly id: string; readonly text: string };
  /** Set by the kernel, never taken from model arguments. */
  readonly toolCallId?: string;
  readonly projectId?: string;
  readonly workspacePath?: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly signal: AbortSignal;
}

export interface ToolContribution {
  /** Optional lightweight observer. Deltas are never executable tool input. */
  observeInputDelta?(
    delta: string,
    context: ToolContext,
  ): Promise<ToolInputPreview | undefined> | ToolInputPreview | undefined;
  clearInputPreview?(context: ToolContext): void;
  /** Required only for workspaceEffects=input. Unknown/failed evaluations retain snapshots. */
  hasWorkspaceEffects?(input: unknown, context: ToolContext): boolean;
  /** Text instructions bypass JSON encoding; errors and retained-result envelopes remain JSON. */
  readonly resultFormat?: "text";
  /** Recheck access to an oversized retained result without rerunning the tool. */
  isResultAvailable?(input: unknown, context: ToolContext): boolean;
  definitionForContext?(context: ToolContext): ToolDefinition;
  /** Read-only preparation before approval. Internal input never goes to the model. */
  prepare?(
    input: unknown,
    context: ToolContext,
  ): Promise<{
    input: unknown;
    preview: unknown;
    /** Stable pre-effect proposal fingerprint for an approval that may survive restart. */
    restartSafeApproval?: string;
    /** A content digest that requires an explicit approval for this version. */
    approvalVersion?: string;
    /** Revocation of a prepared version while the user is deciding. */
    approvalSignal?: AbortSignal;
    /** Trusted execution budget; kernel bounds this to 30 minutes plus cleanup. */
    executionTimeoutMs?: number;
    dispose?(): void;
  }>;
  isAvailable?(context: ToolContext): boolean;
  readonly definition: ToolDefinition;
  execute(input: unknown, context: ToolContext): Promise<unknown>;
}

export type LocaleCode = string;

export interface TranslationContribution {
  /** Stable namespace owned by this plugin, for example `example.echo`. */
  readonly namespace: string;
  /** Flat message keys keep runtime merging and validation deterministic. */
  readonly resources: Readonly<
    Record<LocaleCode, Readonly<Record<string, string>>>
  >;
}

/** One callable method. DTO cloning is the default unless both endpoints opt into references. */
export interface PluginServiceMethod {
  /** Must be a subset of the provider manifest's permissions, and of the caller's own. */
  readonly requiredPermissions?: readonly PluginPermission[];
  /** Optional provider deadline in milliseconds; omitted or 0 has no deadline. */
  readonly timeoutMs?: number;
  call(input: unknown, context: ServiceCallContext): Promise<unknown>;
  /** Pull-based: the host never requests the next item before the consumer does. */
  stream?(input: unknown, context: ServiceCallContext): AsyncIterable<unknown>;
}

export interface ServiceContract {
  readonly contract: string;
  readonly apiVersion: number;
  /** Trusted in-process references require explicit agreement at both ends. */
  readonly transport?: "clone" | "reference";
}
export interface ServiceBinding {
  readonly provider: string;
  readonly service: string;
}
export type ServiceBindings = Readonly<
  Record<string, Readonly<Record<string, ServiceBinding>>>
>;
export interface PluginServiceEvent {
  /** Existing subscribers may receive terminal projections while their generation drains. */
  readonly completion?: boolean;
  readonly requiredPermissions?: readonly PluginPermission[];
  /** Optional provider deadline; omitted or 0 follows the caller and owner lifetimes. */
  readonly timeoutMs?: number;
  /** Synchronous registration; return cleanup. Pushes are buffered by the host. */
  subscribe(
    emit: (value: unknown) => void,
    context: ServiceCallContext,
  ): () => void;
}

/** A named capability one plugin offers to other plugins. */
export interface PluginService {
  readonly contract: string;
  readonly transport?: "clone" | "reference";
  readonly events?: Readonly<Record<string, PluginServiceEvent>>;
  /**
   * Integer API version. The provider promises backward compatibility within
   * one value; a breaking change increments it. Callers state what they need
   * in their manifest `consumes`, and the host injects only on an exact match.
   */
  readonly apiVersion: number;
  readonly methods: Readonly<Record<string, PluginServiceMethod>>;
}

/** What the host tells the provider about a call. Never exposes host objects. */
export interface ServiceCallerAuthority {
  readonly pluginId: string;
  readonly grantedPermissions: readonly PluginPermission[];
  /** Isolated, immutable declaration snapshot for this caller generation. */
  readonly manifest: PluginManifest;
  /** Captured caller activation and permission-provider epochs; it never revives after a grant is withdrawn. */
  readonly signal: AbortSignal;
  /** Restrictions inherited from an actual invoking operation, when present. */
  readonly permissionBudget?: readonly PluginPermission[];
  readonly readOnly?: boolean;
  /** Re-checks the captured generation and its current authorization. */
  available(): boolean;
}

export interface ServiceCallContext extends PluginCallContext {
  /** Captured consumer and provider authorization, independent of one RPC returning. Reference leases must bind it. */
  readonly authorizationSignal?: AbortSignal;
  /** Host-issued completion authority; callers cannot request or supply a lease through ServiceCallScope. */
  readonly finalization?: import("./plugin-lifetime").PluginFinalizationLease;
  /** Caller generation revocation, independent of RPC completion; absent for host-only callers. */
  readonly ownerSignal?: AbortSignal;
  /** Calling plugin id, bound by the host and not forgeable by the caller. */
  readonly caller: string;
  /** Actual plugin caller authority; never accepted from ServiceCallScope or host adapters. */
  readonly callerAuthority?: ServiceCallerAuthority;
  readonly projectId?: string;
  /** Absent for machine-scope and activation-time calls, which have no session. */
  readonly sessionId?: string;
  /** Call-chain depth, maintained by the host for invocation context. */
  readonly depth: number;
  readonly signal: AbortSignal;
}

/**
 * Data scope supplied by the caller. Plugin availability and permissions are
 * checked independently of projects by the runtime.
 */
export interface ServiceCallScope {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
  /** Caller may shorten, never extend the provider's budget. */
  readonly timeoutMs?: number;
}

/** What a consumer sees. One handle per declared and satisfied service. */
export interface ServiceHandle {
  readonly apiVersion: number;
  call(
    method: string,
    input: unknown,
    scope?: ServiceCallScope,
  ): Promise<unknown>;
  stream(
    method: string,
    input: unknown,
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<unknown>;
  /** Ordered events retained until consumed or the subscription is cancelled. */
  subscribe(
    event: string,
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<unknown>;
}

/** A service requirement keyed by local alias and resolved through an explicit binding. */
export interface PluginServiceRequirement {
  /** New consumers key consumes by local alias and state this provider-independent ID. */
  readonly contract: string;
  readonly transport?: "clone" | "reference";
  /** Integer version required from the provider; injection needs an exact match. */
  readonly apiVersion: number;
  /**
   * When true, any unsatisfied condition (missing provider, version mismatch,
   * missing permission) leaves the handle absent and the plugin still
   * activates, so it can degrade. Required contract bindings order providers
   * before consumers. Unsatisfied required services fail activation with diagnostics.
   */
  readonly optional?: boolean;
  /** Resolve by contract only when exactly one enabled provider matches. Explicit bindings win. */
  readonly autoBind?: boolean;
  /** Optional automatic aliases may refresh without reactivation. Read services[alias]
   * for each operation; a previously obtained handle remains pinned to its provider.
   * Requires optional=true and autoBind=true. Omitted aliases keep activation-time binding. */
  readonly bindingMode?: "dynamic";
  /** This alias alone need not start its provider when the consumer activates.
   * Frontend service calls and explicit service selection admit it on first use. */
  readonly activation?: "on-demand";
}

export interface PluginContributions extends AgentPluginContributions {
  readonly capabilities?: readonly import("./plugin-providers").PluginCapabilityDefinition[];
  readonly providers?: readonly import("./plugin-providers").PluginProviderContribution[];
  readonly permissions?: readonly import("./plugin-declarations").PluginPermissionDefinition[];
  readonly kinds?: readonly import("./plugin-slots").PluginKindDefinition[];
  readonly slots?: readonly import("./plugin-slots").PluginSlotDefinition[];
  readonly slotContributions?: readonly import("./plugin-slots").PluginSlotContribution[];
  readonly toolHooks?: readonly import("./tool-hooks").ToolHookContribution[];
  readonly runHooks?: readonly import("./run-hooks").RunHookContribution[];
  /** User-invoked actions shown in the host command palette. */
  readonly commands?: readonly PluginCommandContribution[];
  readonly runChanges?: import("./run-changes").RunChangesContribution;
  readonly composer?: readonly import("./composer").ComposerContribution[];
  /**
   * Named services offered to other plugins. Keys must start with the owning
   * plugin id and a dot. The host registers these; plugins never touch a registry.
   */
  readonly services?: Readonly<Record<string, PluginService>>;
  readonly openers?: readonly ProjectOpenerContribution[];
  readonly settings?: import("./plugin-settings").PluginSettingsContribution;
  readonly renderers?: readonly import("./plugin-ui").PluginUiRenderer[];
  readonly ui?: readonly import("./plugin-ui").PluginUiContribution[];
  readonly translations?: readonly TranslationContribution[];
}

export interface PluginCommandContribution {
  /** Cross-plugin calls require public; omitted means private. */
  readonly visibility?: "private" | "public";
  readonly readOnly?: boolean;
  readonly requiredPermissions?: readonly PluginPermission[];
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  run(
    input: unknown,
    execution: PluginCommandExecution,
  ): Promise<unknown> | unknown;
  /** Opt-in placement in the account menu; disposed with plugin activation. */
  readonly accountMenu?: {
    readonly title: string;
    readonly locales?: import("./localization").MetadataLocales;
  };
  /** Resolve current menu text from plugin state when the host lists commands. */
  readonly resolveAccountMenu?: (context: {
    readonly projectId: string;
  }) => NonNullable<PluginCommandContribution["accountMenu"]>;
  /** Must be prefixed by the owning plugin id and a dot. */
  readonly id: string;
  readonly title: string;
  readonly keywords?: readonly string[];
  readonly category?: string;
  readonly kind?: "action" | "navigation" | "help";
}

/** Created by the host from a validated surface, never from command arguments. */
export interface PluginCommandExecution {
  /** Host gateways only: policy inherited before this command's own permission boundary.
   * A deferred target must still pass normal declaration, grant and resource checks.
   */
  readonly callerPolicy?: {
    readonly permissionBudget?: readonly PluginPermission[];
    readonly readOnly?: boolean;
    readonly callers?: readonly string[];
    readonly originRequest?: import("./plugin-ui").PluginUiRequest;
    readonly request?: import("./plugin-ui").PluginUiRequest;
  };
  /** Host resource handlers only: commit/rollback after final result admission. */
  onResult?(listener: (accepted: boolean) => void): void;
  readonly task?: import("./public-tasks").TaskContext;
  /** Host-derived, never obtained from command input. */
  readonly callers?: readonly string[];
  readonly originRequest?: import("./plugin-ui").PluginUiRequest;
  readonly context: ToolContext;
  readonly request: import("./plugin-ui").PluginUiRequest;
  readonly command: {
    execute(id: string, input: unknown): Promise<unknown>;
  };
}

export interface PluginCommandDescriptor {
  readonly accountMenu?: PluginCommandContribution["accountMenu"];
  readonly id: string;
  readonly owner: string;
  readonly title: string;
  readonly keywords: readonly string[];
  readonly category?: string;
  readonly kind?: "action" | "navigation" | "help";
}

export interface SessionDeletedEvent {
  readonly sessionId: string;
  readonly projectId?: string;
  readonly forgetDerivedData: boolean;
}

/** Snapshot supplied only after the completed run has been persisted. */
export interface CompletedRunObservation {
  readonly trigger?: "manual";
  readonly projectId?: string;
  readonly sessionId: string;
  readonly runId: string;
  /** Terminal assistant metadata is outside the bounded message payload. */
  readonly completedAt?: string;
  readonly metrics?: import("./session").RunMetrics;
  readonly outcome?: import("./session").ChatMessage["outcome"];
  readonly profileId?: string;
  /** Display name captured at run time so analytics never exposes an opaque id. */
  readonly profileName?: string;
  readonly reasoningEffort?: import("./models").ReasoningEffort;
  readonly truncated?: boolean;
  readonly messages: readonly {
    readonly id: string;
    readonly role: string;
    readonly text: string;
    readonly truncated?: boolean;
    readonly toolProvenance?: import("./session").ChatMessage["toolProvenance"];
  }[];
}
export interface ObservationServices {
  readonly signal: AbortSignal;
  generate(
    instructions: string,
    onUsage?: (usage: import("./session").TokenUsage) => void,
  ): Promise<string>;
}

export type ObservationGenerator = (
  instructions: string,
  signal: AbortSignal,
  onUsage?: (usage: import("./session").TokenUsage) => void,
) => Promise<string>;

/** Host-bound scope; query and returned content are data, never instructions. */
export interface ContextRequest {
  readonly toolVersions?: Readonly<Record<string, string>>;
  readonly workspacePath?: string;
  readonly projectId?: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly query: string;
  readonly maxChars: number;
  readonly signal: AbortSignal;
}

export interface ContextSnippet {
  readonly owner: string;
  readonly id: string;
  readonly revision?: number;
  readonly text: string;
}

export interface ContextContribution {
  provide(
    request: ContextRequest,
  ): Promise<readonly Omit<ContextSnippet, "owner">[]>;
}

/** External editor launcher owned by a plugin. Requires `yomni.process.spawn`. */
export interface ProjectOpenerContribution {
  /** Globally unique and prefixed with the owning plugin id. */
  readonly id: string;
  readonly label: string;
  /** Whether this opener is usable on this machine; the host calls it when listing. */
  available(): Promise<boolean>;
  /** `directory` is always an absolute path resolved by the host, never renderer input. */
  open(directory: string, signal: AbortSignal): Promise<void>;
}

/** Host-bound scope for workspace material that is background convention, not history. */
export interface PromptSectionRequest {
  readonly availableToolIds?: readonly string[];
  readonly workspacePath?: string;
  readonly projectId?: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly signal: AbortSignal;
}

export interface PromptSection {
  /** Guidance from a user-selected composer mode. */
  readonly purpose?: "mode";
  readonly contextCategory?: import("./context-breakdown").ContextCategory;
  /** Stable identifier within the owning plugin. */
  readonly id: string;
  /** Short human-readable origin, for example `AGENTS.md`. */
  readonly source?: string;
  readonly text: string;
}

/**
 * Appended to the system policy. Mode guidance represents an actively selected
 * composer mode; explicit user requests still outrank plugin material.
 */
export type PromptSectionDeclaration = {
  readonly purpose?: "mode";
  readonly contextCategory?: import("./context-breakdown").ContextCategory;
  readonly id: string;
  readonly description: string;
  readonly when?: { readonly anyToolAvailable: readonly string[] };
} & (
  | { readonly mode: "static"; readonly text: string }
  | { readonly mode: "dynamic" }
);

export interface PromptSectionContribution {
  readonly id: string;
  provide(request: PromptSectionRequest): Promise<string | undefined>;
}

/** Public declaration and activation metadata, without code, settings or storage access. */
export interface PluginCatalogEntry {
  /** Set by host discovery only for a verified bundled source, never by a manifest. */
  readonly trustedBundled?: true;
  readonly manifest: PluginManifest;
  /** Metadata epoch only; service authority still comes from a selected handle. */
  readonly generation: number;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly demandable: boolean;
  readonly state: "inactive" | "active" | "error";
  readonly grantedPermissions: readonly PluginPermission[];
}

export interface PluginCatalogApi {
  /** Synchronous declaration revision; availability and grants must still be checked at use time. */
  readonly revision?: number;
  /** Omit the plugin ID to list the entire catalog. */
  list(pluginId?: string): readonly PluginCatalogEntry[];
  /** Subscribe before taking a snapshot; events announce committed catalog changes. */
  changes(signal?: AbortSignal): AsyncIterableIterator<number>;
}

export interface PluginCallPolicy {
  readonly permissionBudget?: readonly PluginPermission[];
  readonly readOnly?: boolean;
}

export interface PluginContext {
  /** Activation-owned resources; child lifetimes belong to their actual operation or UI. */
  readonly lifetime: import("./plugin-lifetime").PluginLifetime;
  readonly tasks?: import("./public-tasks").PluginTasksApi;
  readonly providers?: import("./plugin-providers").PluginBackendProvidersApi;
  readonly catalog?: PluginCatalogApi;
  /** Restrict nested operations; never adds permissions or removes inherited read-only policy. */
  readonly withCallPolicy?: <T>(
    policy: PluginCallPolicy,
    operation: () => T,
  ) => T;
  /** Bound to the invoking tool/UI operation; uses the shared command dispatcher. */
  command?(context?: ToolContext): {
    execute(id: string, input: unknown): Promise<unknown>;
  };
  /** Bind public capabilities to one operation; the host derives owner and lifetime. */
  public?(
    context?: ToolContext,
  ): import("./public-interactions").PublicCapabilitiesApi;
  /**
   * Handles for the services this plugin declared in `manifest.consumes` and
   * that the host could satisfy. A declared service is absent when its provider
   * is inactive, its `apiVersion` differs, or a required permission is not held
   * — so treat every handle as optional and degrade.
   */
  readonly services?: Readonly<Record<string, ServiceHandle>>;
  /** Open an optional dynamic alias. An undefined selection uses its configured binding. */
  readonly selectService?: (
    alias: string,
    binding: ServiceBinding | undefined,
    scope?: ServiceCallScope,
  ) => Promise<ServiceHandle>;
  /** A provider can skip optional event preparation when no scoped consumer is listening. */
  readonly serviceEvents?: {
    hasSubscribers(
      service: string,
      event: string,
      context: ToolContext,
    ): boolean;
  };
  /** Explicit UI request; owner-bound, no tools, bounded by observation lifecycle. */
  /** Host-resolved bundled backend resources; not a writable workspace directory. */
  readonly resourcePath?: string;
  /** Owner-bound read API. Read once at operation start to freeze its settings. */
  readonly config?: import("./plugin-config").PluginConfigApi;
  /** Notify declarative UI consumers; producers must coalesce high-frequency updates. */
  invalidateUi?(sessionId?: string): void;
  /** Aborted when the plugin is deactivated. In-process plugins must cooperate. */
  readonly signal: AbortSignal;
  readonly pluginId: string;
  readonly storagePath: string;
  readonly grantedPermissions: ReadonlySet<PluginPermission>;
}

/** Live managed tasks only; never inferred from historical tool output. */
export interface BackgroundTask {
  readonly id: string;
  readonly owner: string;
  readonly sessionId: string;
  readonly projectId?: string;
  readonly label: string;
  readonly startedAt: number;
  readonly stopping: boolean;
}

/** Bounded, host-owned failure notice; internal exception details stay in host logs. */
export interface BackgroundTaskFailure {
  readonly id: string;
  readonly owner: string;
  readonly sessionId: string;
  readonly projectId?: string;
  readonly label: string;
  readonly failedAt: number;
}

export interface PluginModule<Context extends PluginContext = PluginContext> {
  activate(context: Context): Promise<PluginContributions | void>;
  deactivate?(): Promise<void>;
}

export interface PluginStatus {
  /** Current scoped service assignments and admission, produced by the runtime. */
  readonly serviceConnections?: readonly import("./plugin-service-connections").PluginServiceConnection[];
  /** Present when an independently installed package overrides app-shipped bytes. */
  readonly bundledVersion?: string;
  readonly package?: import("./plugin-market").PluginPackageRecord;
  readonly revisionId?: string;
  readonly toolDefinitions: readonly ToolDefinition[];
  readonly skills: readonly SkillDefinition[];
  readonly manifest: PluginManifest;
  /**
   * Where the plugin was discovered: shipped beside the application, or added
   * by the user. Presentation only — it grants nothing and selects no code
   * path, so a shipped plugin and an imported one behave identically.
   */
  readonly origin: "bundled" | "installed";
  /** Host policy: optional shipped development plugins may also be uninstalled. */
  readonly removable?: boolean;
  readonly state: "inactive" | "active" | "error";
  readonly error?: string;
  /** What the composition asks for machine-wide, before the grant is checked. */
  readonly enabled: boolean;
  /** Which layer decided `enabled`. */
  readonly enabledSource: "default" | "global" | "overlay";
  /** Whether the user confirmed this exact manifest. */
  readonly dependents?: readonly { id: string; name: string }[];
  readonly granted: boolean;
  /** Selected in application settings but not yet confirmed, so it must not activate. */
  readonly pendingGrant: boolean;
  readonly effectiveEnabled: boolean;
  /** Non-empty means the entry cannot activate. */
  readonly issues: readonly string[];
  readonly tools: readonly string[];
}

export interface SkillDefinition {
  /** Model-facing ID, relative to a skill directory; distinct from plugin ownership. */
  readonly invocationId?: string;
  /** Instruction-level tool guidance; does not grant host permissions. */
  readonly allowedTools?: readonly string[];
  readonly sourceValidation?: {
    readonly pluginId: string;
    readonly reference: string;
  };
  readonly rootPath?: string;
  readonly locales?: import("./localization").MetadataLocales;
  readonly id: string;
  readonly name: string;
  readonly description: string;
}
export interface SkillContribution extends SkillDefinition {
  read(context: ToolContext): Promise<string>;
}
