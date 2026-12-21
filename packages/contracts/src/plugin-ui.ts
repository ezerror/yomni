import type { PluginCallRequest } from "./plugin-lifetime";
import type { PluginPermission, ToolContext } from "./plugins";

export const PANEL_LAUNCHER_ICONS = [
  "globe",
  "terminal",
  "file",
  "box",
  "folder",
  "git-diff",
  "history",
] as const;
export type PanelLauncherIcon = (typeof PANEL_LAUNCHER_ICONS)[number];

/** Plugin-owned header entry. The host supplies a location, authority and lifetime,
 * never a button or popup. This API is also available to trusted panel renderers. */
export interface PluginHostEntryProps {
  api: Pick<
    import("./plugin-surface").PluginFrontendApi,
    | "ready"
    | "snapshot"
    | "action"
    | "onChanged"
    | "onThemeChanged"
    | "slots"
    | "command"
    | "services"
    | "toast"
    | "dialog"
  >;
  snapshot: import("./plugin-surface").PluginSurfaceSnapshot;
  active: boolean;
  overlayRoot?: HTMLElement | undefined;
}

/** Direct host React workbench. All calls remain bound to its admitted contribution. */
export type PluginHostWorkbenchApi = Pick<
  import("./plugin-surface").PluginFrontendApi,
  | "ready"
  | "snapshot"
  | "action"
  | "onChanged"
  | "services"
  | "onThemeChanged"
  | "openSettings"
  | "openConversation"
  | "listModels"
  | "requestConversation"
  | "pickWorkspaceDirectory"
> & {
  readAsset(path: string): Promise<{ bytes: Uint8Array; mime: string }>;
  saveFile(file: { name: string; bytes: Uint8Array }): Promise<boolean>;
};

export interface PluginHostWorkbenchProps {
  api: PluginHostWorkbenchApi;
  snapshot: import("./plugin-surface").PluginSurfaceSnapshot;
  active: boolean;
  overlayRoot?: HTMLElement | undefined;
}

/** Portable, data-only UI. No HTML, JavaScript, CSS or Electron objects cross this boundary. */
export type PluginUiNode =
  | {
      type: "choice-list";
      title: string;
      backAction: string;
      searchPlaceholder: string;
      action: string;
      selectedValue: string;
      groups: readonly {
        label?: string;
        options: readonly { label: string; value: string; icon?: "branch" }[];
      }[];
    }
  | {
      type: "configuration-link";
      label: string;
      value?: string;
      action: string;
      icon?: "branch" | "environment";
    }
  | {
      type: "toggle";
      label: string;
      checked: boolean;
      action: string;
      disabled?: boolean;
      description?: string;
      icon?: "worktree";
    }
  | {
      type: "table";
      caption?: string;
      columns: readonly string[];
      rows: readonly (readonly string[])[];
    }
  | { type: "skill-import"; label: string; path: string }
  | {
      type: "conversation-link";
      label: string;
      sessionId: string;
      messageId?: string;
    }
  | {
      type: "status";
      label: string;
      state: "pending" | "running" | "done";
      detail?: string;
    }
  | {
      type: "link";
      label: string;
      url: string;
      description?: string;
      icon?: string;
    }
  | {
      type: "result-list";
      query?: string;
      queryLabel?: string;
      limitLabel?: string;
      countLabel?: string;
      items: readonly {
        title: string;
        url: string;
        description?: string;
        icon?: string;
      }[];
    }
  | {
      type: "choice-form";
      readonly selected?: readonly number[];
      readonly readOnly?: boolean;
      readonly responseText?: string;
      action: string;
      options: readonly string[];
      multiple: boolean;
      label: string;
      placeholder: string;
      maxLength: number;
    }
  | {
      type: "console";
      cwd: string;
      command: string;
      description?: string;
      output: string;
      status?: string;
    }
  | { type: "code"; text: string }
  | {
      /** Read-only prose or extracted page content. Rendered as text, never HTML. */
      type: "document";
      text: string;
      previewText?: string;
      label?: string;
      meta?: string;
      expandLabel?: string;
      collapseLabel?: string;
    }
  | {
      /** Indeterminate progress for a live plugin operation. */
      type: "progress";
      label: string;
      description?: string;
    }
  | {
      type: "diff";
      before: string;
      after: string;
      startLine?: number;
      truncated?: boolean;
    }
  | { type: "text"; text: string; tone?: "muted" | "success" }
  | { type: "stack" | "row"; children: readonly PluginUiNode[] }
  | {
      type: "button";
      label: string;
      action: string;
      value?: string;
      icon?: "circle" | "progress" | "check" | "trash";
      quiet?: boolean;
    }
  | {
      type: "form";
      initialValue?: string;
      /** Opaque plugin data returned with text as a JSON envelope on submission. */
      context?: string;
      label: string;
      placeholder: string;
      action: string;
      maxLength: number;
      multiline?: boolean;
      submitIcon?: "plus" | "send";
    }
  | {
      type: "select";
      label: string;
      action: string;
      /** Opaque plugin context returned with the selected option. */
      context?: string;
      value: string;
      options: readonly { label: string; value: string }[];
    }
  | { type: "open-slot"; label: string; target: string };

export interface PluginUiView {
  /** Read-only content presence for a host-owned conversation workbench empty state. */
  conversationView?: {
    hasContent: boolean;
    workspaceKey?: string;
    composerDrafts?: readonly {
      id: string;
      revision: number;
      reference: import("./composer").ComposerContextReference;
      consumedReferences?: readonly import("./composer").ComposerConsumedReference[];
    }[];
    followupContexts?: readonly {
      sessionId: string;
      messageId: string;
      reference: import("./composer").ComposerContextReference;
    }[];
  };
  /** Readiness for the host-owned audio control; preparation stays plugin-owned. */
  audioInput?: {
    ready: boolean;
    realtime?: boolean;
    optimize?: boolean;
    preparing?: boolean;
    error?: string;
    /** Current preparation stage; totals are optional for indeterminate work. */
    progress?: { label: string; completed?: number; total?: number };
  };
  /** Hide the inner heading when the tool summary already carries the title. */
  header?: boolean;
  /** Opt in to the host's bounded scrolling result body. */
  scroll?: boolean;
  /** JSON state for a plugin-owned frontend, never host capabilities. */
  data?: unknown;
  /** Opt in to owner invalidations for a live result (static history does not refresh). */
  live?: boolean;
  /** Hide an inline plugin surface while it has no content to show. */
  hidden?: boolean;
  width?: "normal" | "wide";
  /** Isolated local document for composer/overlay extension points. No access to host DOM. */
  surface?: { html: string; width?: number; height?: number };
  title: string;
  badge?: string;
  children: readonly PluginUiNode[];
}
export interface PluginUiDescriptor {
  readonly requiredPermissions?: readonly PluginPermission[];
  /** Optional visibility constraint for conversation headers and before-input UI. */
  workModes?: readonly import("./session").ConversationWorkMode[];
  /** Opt-in centered overlay immediately above the conversation composer. */
  beforeComposerLayout?: "floating";
  /** An owner-bound mode shown in the composer menu and slash commands. */
  composerMode?: {
    title: string;
    /** Public icon name; presentation never depends on the plugin's identity. */
    icon?: string;
    description?: string | undefined;
    locales?: import("./localization").MetadataLocales;
    alias: string;
    action: string;
  };
  /** Same-owner callable commands available through the isolated frontend bridge. */
  capabilities?: readonly import("./plugin-providers").PluginCapabilityReference[];
  commands?: readonly string[];
  /** Producer invalidates explicitly; local state writes need no global catalog refresh. */
  commandInvalidation?: "manual";
  /** Optional producer-selected command payload and execution bounds; omitted fields are unbounded. */
  commandLimits?: {
    readonly maxInputChars?: number | undefined;
    readonly maxResultChars?: number | undefined;
    readonly maxResultValues?: number | undefined;
    readonly timeoutMs?: number | undefined;
  };
  /** Opt-in project binding. Omitted scope preserves the opening conversation. */
  scope?: "project" | "conversation";
  /** Opt-in to lazy workspace restoration. Unsupported panels require manual reopening. */
  restoreVersion?: number;
  /** Allow an inactive restore of the selected conversation tab during idle time.
   * Render must be safe without user interaction and without native resources. */
  prepareOnRestore?: {
    /** Run the optional preparePanelResources export after admission, alongside the view read. */
    readonly resources?: true;
    /** Metadata only. These commands must already be declared on this panel. */
    readonly commands?: readonly string[];
  };
  /** Optional producer-selected UI action bounds; no input or time bounds apply by default. */
  actionLimits?: {
    readonly maxValueChars: number;
    readonly timeoutMs?: number | undefined;
  };
  /** Optional producer-selected view data bounds. */
  viewLimits?: { readonly maxChars: number; readonly maxValues: number };
  /** Host-owned microphone control routed to a same-owner composer action. */
  audioInput?: { contributionId: string; prepareCommand?: string };
  /** Full application workbench, rendered directly in the host. Custom UI uses hostRenderer. */
  workbench?: {
    title: string;
    icon?:
      | "box"
      | "calendar"
      | "clock"
      | "files"
      | "network"
      | "waypoints"
      | "kanban"
      | "inbox";
    order?: number;
    locales?: import("./localization").MetadataLocales;
  };
  /** Opt-in alternate view of the current native conversation. Host workbench only.
   * The host owns the view switch and passes the same project/session identity. */
  conversationView?: {
    title: string;
    placement?: "conversation" | "workbench";
    canvasOnly?: boolean;
    materials?: boolean;
    materialDropAction?: string;
    sessionMountAction?: string;
    nativeRequests?: boolean;
    nativeComposer?: boolean;
    draftCommitAction?: string;
    draftStageAction?: string;
    followupStageAction?: string;
    draftReferencesAction?: string;
    locales?: import("./localization").MetadataLocales;
  };
  /** Panel launcher for an embedded conversation stage owned by this plugin. */
  stageId?: string;
  /** Plugin-owned immersive conversation presentation. */
  stage?: {
    title: string;
    /** Sandboxed DOM stage with host composer overlay and optional docking. */
    embedded?: boolean;
    image?: string;
    /** Safe space around the floating composer for plugin-owned controls. */
    composerLayout?: { width: number; compactBottom: number };
    composerTheme?: {
      light: {
        surface: string;
        text: string;
        muted: string;
        border: string;
        accent: string;
      };
      dark: {
        surface: string;
        text: string;
        muted: string;
        border: string;
        accent: string;
      };
    };
    locales?: import("./localization").MetadataLocales;
  };
  /** Key from manifest.frontends. Unavailable for yomni.ui.workbench. */
  frontend?: string;
  /** Named host React module, admitted through the ordinary plugin review flow. */
  hostRenderer?: string;
  /** Opt-in to rendering this provider's resource as a message attachment. */
  messagePresentation?: boolean;
  /** Optional manifest.hostRenderers key used only for message attachments.
   * Its component receives loadPanel(), bound to the same instance's main
   * renderer. Both entries receive the same presentationState (Map) until
   * their last port closes within this owner, account, project and session.
   * Hosts without this feature render both with hostRenderer. */
  messageRenderer?: string;
  /** Standalone structured content tag rendered by this message-capable panel. */
  contentDirective?: string;
  /** Owner-bound opaque HTML documents; requires browser.control. */
  sandboxDocuments?: boolean;
  /** Opt-in action shown in the empty sidebar launcher. */
  launcher?: {
    image?: string;
    /** Each launcher activation may create a fresh resource with an instanceKey. */
    multiple?: boolean;
    title: string;
    description?: string;
    locales?: import("./localization").MetadataLocales;
    icon?: PanelLauncherIcon;
    /** File-oriented panels can use the current content title for a file icon. */
    contentIcon?: "file";
    /** Default entry when this empty dock region is opened. Lower order wins. */
    defaultRegion?: "right" | "bottom";
    defaultOrder?: number;
  };
  id: string;
  owner: string;
  /** Concrete owner-defined slot, also available for legacy registrations. */
  slotId?: string;
  /** Portable presentation role retained for existing renderers. */
  slot:
    | "yomni.ui.inline"
    | "yomni.window.overlay"
    | "yomni.conversation.composer"
    | "yomni.conversation.composer.dock"
    | "yomni.sidebar.footer.action"
    | "yomni.settings.general.item"
    | "yomni.settings.theme.item"
    | "yomni.composer.environment"
    | "yomni.conversation.welcome.hero"
    | "yomni.conversation.welcome.context"
    | "yomni.conversation.welcome.body"
    | "yomni.conversation.before-composer"
    | "yomni.conversation.header"
    | "yomni.conversation.stage"
    | "yomni.tool.result"
    | "yomni.tool.approval"
    | "yomni.ui.panel"
    | "yomni.ui.workbench";
  /** Capability routing, not a dependency on a particular plugin ID. */
  accepts?: "web" | "file";
  /** Persist page cookies in an owner-specific browser session. */
  persistentSession?: boolean;
  /** Explicit native grants; the guest never receives Electron objects. */
  nativeCapabilities?: readonly ("web-preview" | "terminal")[];
  /** Declared backend commands that own business actions requested by native documents. */
  nativeHandlers?: { readonly browserExtensions?: string };
  toolNames?: readonly string[];
  icon?: "checklist" | "box";
}
export interface PluginUiRequest extends PluginCallRequest {
  /** A retained terminal panel must only attach to its existing process. */
  reconnectOnly?: true;
  /** Stable for one mounted view; omitted for one-shot UI requests. */
  mountId?: string;
  /** Host-selected presentation; does not grant additional authority. */
  presentation?: "message";
  /** Project-scoped workbench requests use an empty sessionId, without creating a conversation. */
  projectId?: string;
  resource?: string;
  toolCallId?: string;
  approvalId?: string;
  id: string;
  sessionId: string;
  locale: string;
  tool?: { name: string; input: unknown; result?: string };
  action?: { id: string; value?: string | undefined };
}
/** Opaque provider-owned content, rendered outside the message's Markdown. */
export interface PluginMessageAttachment {
  readonly owner: string;
  readonly id: string;
  readonly resource: string;
}
/** Props passed directly to a trusted plugin's React tool renderer. */
export interface PluginToolRendererProps {
  call: { id: string; name: string; input: unknown };
  result?: string;
  state: "running" | "done" | "failed" | "interrupted";
  title: string;
  locale: "zh" | "en";
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Business snapshot from the contribution; React owns its presentation. */
  data?: unknown;
  busy?: boolean;
  error?: string;
  /** Uses the contribution's declared actions and the current tool/session binding. */
  act?(action: string, value?: string): Promise<boolean>;
  openSlot?(id: string): void;
}
export interface PluginUiContribution
  extends Omit<PluginUiDescriptor, "owner" | "slot" | "slotId"> {
  slot: Exclude<PluginUiDescriptor["slot"], "yomni.ui.inline">;
  /** Same-owner callable commands admitted by this surface. */
  capabilities?: readonly import("./plugin-providers").PluginCapabilityReference[];
  commands?: readonly string[];
  requiredPermissions: readonly PluginPermission[];
  actions?: readonly string[];
  /** Actions that return a view without changing shared plugin state. Skip broadcast invalidation. */
  readOnlyActions?: readonly string[];
  /** Real-time PTY binding; requires panel + terminal native capability. */
  bindTerminal?(
    request: PluginUiRequest,
    context: ToolContext,
  ): import("./terminal").PluginTerminalPort;
  render(
    request: PluginUiRequest,
    context: ToolContext,
    execution?: import("./plugins").PluginCommandExecution,
  ): Promise<PluginUiView>;
  act?(
    action: NonNullable<PluginUiRequest["action"]>,
    context: ToolContext,
    request: PluginUiRequest,
  ): Promise<void>;
  /** Called when a mounted view is hidden, removed, or changes binding. */
  unmount?(
    request: PluginUiRequest,
    context: ToolContext,
  ): void | Promise<void>;
}
export interface PluginUiChange {
  /** Content updates view data; connections updates recorded service selections/revocations.
   * Plugin declarations remain unchanged; connection diagnostics still consume these events. */
  kind?: "content" | "connections";
  /** Host-only development code replacement; invalidates compiled renderer modules. */
  codeChanged?: boolean;
  owner?: string;
  sessionId?: string;
}

export type PluginUiRenderer = Omit<PluginUiContribution, "slot" | "slotId">;
export type PluginUiPresentation =
  PluginUiDescriptor["slot"] extends `yomni.${infer Role}` ? Role : never;

/** Original position names are translated once at the boundary for previously packaged UI. */
const legacyUiSlots = {
  "yomni.conversation.before-composer": "yomni.composer.before-input",
  "yomni.conversation.header": "yomni.app-conversations.header",
  "yomni.conversation.composer": "yomni.composer.controls",
  "yomni.conversation.composer.dock": "yomni.composer.dock",
  "yomni.sidebar.footer.action": "yomni.app-conversations.sidebar-footer",
  "yomni.settings.general.item": "yomni.settings.general.items",
  "yomni.settings.theme.item": "yomni.settings.theme.items",
  "yomni.conversation.welcome.hero": "yomni.app-conversations.welcome.hero",
  "yomni.conversation.welcome.context":
    "yomni.app-conversations.welcome.context",
  "yomni.conversation.welcome.body": "yomni.app-conversations.welcome.body",
  "yomni.composer.environment": "yomni.app-conversations.composer-environment",
  "yomni.conversation.stage": "yomni.app-conversations.stage",
  "yomni.window.overlay": "yomni.app-conversations.window-overlays",
  "yomni.tool.result": "yomni.agent-tools.ui.tool.result",
  "yomni.tool.approval": "yomni.agent-tools.ui.tool.approval",
  "yomni.ui.panel": "yomni.app-conversations.panels",
  "yomni.ui.workbench": "yomni.app-conversations.workbenches",
} as const satisfies Record<
  Exclude<PluginUiDescriptor["slot"], "yomni.ui.inline">,
  string
>;

export function legacyUiSlotId(position: PluginUiDescriptor["slot"]): string {
  if (position === "yomni.ui.inline")
    throw new Error("Inline renderer requires a named slot");
  return legacyUiSlots[position];
}

export function uiDescriptorSlotId(
  descriptor: Pick<PluginUiDescriptor, "slot" | "slotId">,
): string | undefined {
  return (
    descriptor.slotId ??
    (descriptor.slot === "yomni.ui.inline"
      ? undefined
      : legacyUiSlotId(descriptor.slot))
  );
}
export function legacyUiPosition(
  slot: string,
): PluginUiDescriptor["slot"] | undefined {
  return PLUGIN_UI_POSITIONS.find(
    (position) => legacyUiSlots[position] === slot,
  );
}

/** Public position names accepted by the portable UI registration contract. */
export const PLUGIN_UI_POSITIONS = [
  "yomni.conversation.before-composer",
  "yomni.conversation.header",
  "yomni.conversation.composer",
  "yomni.conversation.composer.dock",
  "yomni.sidebar.footer.action",
  "yomni.settings.general.item",
  "yomni.settings.theme.item",
  "yomni.conversation.welcome.hero",
  "yomni.conversation.welcome.context",
  "yomni.conversation.welcome.body",
  "yomni.composer.environment",
  "yomni.conversation.stage",
  "yomni.window.overlay",
  "yomni.tool.result",
  "yomni.tool.approval",
  "yomni.ui.panel",
  "yomni.ui.workbench",
] as const satisfies readonly PluginUiDescriptor["slot"][];
export const UI_DESCRIPTOR_KIND = {
  id: "yomni.ui.descriptor",
  version: 1,
} as const;
/** The original public position is its versioned data kind; external registrations need no rewrite. */
export const uiPositionKind = (position: PluginUiDescriptor["slot"]) =>
  ({ id: position, version: 1 }) as const;
export interface PluginUiPositionContent {
  readonly descriptor: PluginUiDescriptor;
}
