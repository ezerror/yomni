import { ProviderDelegationService } from "./providers/provider-delegation-service";
import { HOST_RENDERER_ASSET_MAX_BYTES } from "./frontend-assets";
import { registerBrowserNavigation } from "./navigation/browser-navigation-service";
import { DefaultProviderStore } from "./providers/default-provider-store";
import { registerFileNavigation } from "./navigation/file-navigation-service";
import { migratePluginStorage } from "./plugin-storage-migration";
import {
  PublicCapabilityService,
  type PublicSource,
} from "../public-capabilities/public-capability-service";
import { createPublicCapabilities } from "@modera/plugin-sdk/public-capabilities";
import { BrowserWindow, clipboard, dialog } from "electron";
import { registerClipboardCommands } from "./clipboard/clipboard-command-service";
import { serviceAgentFactory } from "@modera/agent-host";
import { localData } from "./local-data";
import { desktopWindowsExtension } from "./desktop-windows-extension";
import { notificationExtension } from "./notification-extension";
import { schedulingExtension } from "./scheduling-extension";
import { delegationExtension } from "./delegation-extension";
import {
  mkdir,
  readFile,
  realpath,
  writeFile,
  rename,
  rm,
  lstat,
} from "@modera/plugin-sdk/workspace-fs";
import {
  dirname,
  join,
  basename,
  resolve,
} from "@modera/plugin-sdk/workspace-path";
import { randomUUID } from "node:crypto";
import { readPackageTree, treeDigest } from "./plugin-package";
import {
  samePluginApproval,
  localizeMetadata,
  type PluginStatus,
} from "@modera/contracts";
import {
  cancellable,
  requestedPlugins,
  resolveComposition,
  dumpComposition,
  type CompositionLayer,
  type PluginSource,
  type ResolvedComposition,
} from "@modera/plugin-host";
import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import type { ToolRegistry } from "@modera/agent-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { HostError } from "../infrastructure/host-error";
import { localPluginSource } from "./local-plugin-source";
import { scanPluginDirectories } from "./plugin-directory";
import { localSkillSource } from "./local-skill-source";
import { scanSkillDirectory } from "./skill-directory";
import {
  PluginConfigStore,
  configurationScopeKey,
} from "./plugin-config-store";
import { GrantLedger, manifestFingerprint } from "./grant-ledger";
import { FileCommandService } from "./files/file-command-service";
import { ProcessCommandService } from "../processes/process-command-service";
import { backendCommandClient } from "./commands/backend-command-client";
import { COMPOSITION_FILE, setLayerEnabled } from "./composition-store";
import {
  isWorkspaceDisconnected,
  withOptionalRemoteOperations,
} from "../infrastructure/optional-remote-operations";

interface ImportRecord {
  skillScope?: { projectId: string; workspacePath?: string };
  package?: import("@modera/contracts").PluginPackageRecord & {
    treeDigest: string;
  };
  id: string;
  directory: string;
  manifest: string;
  kind?: "skill" | "plugin";
  revision?: { id: string; digest: string };
}

/**
 * Import registry. Enablement used to live here as two boolean maps; it now
 * belongs to the composition layers, so only the registry is still owned here.
 * The legacy maps are read once to migrate an existing installation.
 */
interface Preferences {
  removedBundled?: string[];
  legacyAdopted?: string[];
  pendingConfigCleanup?: string[];
  pendingGrantRevocation?: string[];
  pendingCompositionDisable?: string[];
  installed: ImportRecord[];
  global?: Record<string, boolean>;
  projects?: Record<string, Record<string, boolean>>;
}

export interface PluginServiceOptions {
  readonly importChatFile?: (
    path: string,
  ) => Promise<import("@modera/contracts").Attachment>;
  readonly configurationWorkspace?: (
    projectId: string,
    sessionId: string,
  ) => Promise<string | undefined>;
  readonly configurationScopeCommitted?: (
    projectId: string | null,
    sessionId?: string,
  ) => Promise<void>;
  readonly development?: boolean;
  readonly removableDirectories?: readonly string[];
  /** Previous releases shipped these optional directory names; adopt retained files into user storage. */
  readonly optionalDirectories?: readonly string[];
  /** Directory scan roots for plugins shipped with the application. */
  readonly pluginDirectories?: readonly string[];
  /** Shipped default composition. The product always supplies one. */
  readonly defaultComposition?: string;
  /** The user's own layer. Defaults next to the preferences file. */
  readonly globalComposition?: string;
  /** Highest-precedence layer, for development and tests. */
  readonly overlayComposition?: string;
  readonly grantsFile?: string;
  readonly profile?: string;
  /** Exact app-shipped sources that are part of the trusted core, never directory imports. */
  readonly trustedBundled?: Readonly<Record<string, string>>;
  /** App-owned SKILL.md resources. They contain no executable plugin code. */
  readonly bundledSkills?: readonly PluginSource[];
  /** Opt-in CLI discovery. Project .agents/skills and .modera/skills are also scanned. */
  readonly skillDirectories?: readonly string[];
  /** Session-owned directories are visible in settings, but only usable by their conversations. */
  readonly skillWorkspaces?: () => Promise<
    readonly { projectId: string; sessionId: string; path: string }[]
  >;
  /** Projects, so each one's own layer can be resolved. */
  readonly projects?: () => readonly { id: string; path: string }[];
}

export class PluginService {
  private fileCommands?: FileCommandService;
  private providerDelegations?: ProviderDelegationService;
  providerApprovals(projectId: string) {
    return this.providerDelegations?.list(projectId) ?? [];
  }
  revokeProviderApproval(id: string, projectId: string) {
    if (!this.providerDelegations)
      throw new Error("Provider approvals unavailable");
    return this.providerDelegations.revoke(id, projectId);
  }
  private processCommands?: ProcessCommandService;
  fileAccessList(owner: string, projectId: string) {
    return this.fileCommands?.list(owner, projectId) ?? [];
  }
  async fileAccessAdd(
    owner: string,
    projectId: string,
    path: string,
    write: boolean,
  ) {
    const source = this.sources.get(owner);
    if (
      !source ||
      !this.isGranted(owner, source) ||
      !source.manifest.permissions.includes(write ? "fs.write" : "fs.read")
    )
      throw new Error("Plugin file permission unavailable");
    await this.fileCommands!.add(owner, projectId, path, write);
  }
  async fileAccessRemove(owner: string, id: string) {
    await this.fileCommands!.remove(owner, id);
  }
  configurationReady?: () => Promise<void>;
  desktopWindows?: import("../desktop-windows/desktop-window-service").DesktopWindowService;
  notifications?: import("../notifications/notification-service").NotificationService;
  private readonly development = new Map<
    string,
    {
      owner: string;
      source: PluginSource;
      original?: PluginSource | undefined;
      origin?: "bundled" | "installed" | undefined;
    }
  >();
  private readonly pendingUninstallRefresh = new Set<string>();
  scheduling:
    import("./scheduling-extension").PluginSchedulingHostApi | undefined;
  scheduledWorkspaceAllocator:
    | import("../services/scheduled-workspace-service").ScheduledWorkspaceAllocator
    | undefined;
  delegation:
    import("../services/delegation-service").DelegationService | undefined;
  revisions: import("@modera/contracts").PluginRevisionsApi | undefined;
  requestObservation?: (
    owner: string,
    context: import("@modera/contracts").ToolContext,
    selection: import("@modera/contracts").ModelSelection,
  ) => Promise<void>;
  history: import("@modera/contracts").PluginHistoryHost | undefined;
  imageAttachment:
    | ((
        id: string,
        context: import("@modera/contracts").ToolContext,
      ) => Promise<Buffer>)
    | undefined;
  imageCli: Parameters<typeof localData>[5];
  setCleanupPending(owners: readonly string[]) {
    this.runtime.setCleanupPending(owners);
  }
  private cleanupProcessor?: () => Promise<void>;
  setCleanupProcessor(processor: () => Promise<void>) {
    this.cleanupProcessor = processor;
  }
  sessionCleanupOwners() {
    return [
      ...new Set([
        ...this.runtime.sessionCleanupOwners(),
        ...(this.processCommands?.owners() ?? []),
        ...this.runtime.tasks
          .list()
          .filter((t) => t.scope === "session")
          .map((t) => t.owner),
      ]),
    ];
  }
  cleanupSession(
    owner: string,
    event: import("@modera/contracts").SessionDeletedEvent,
    signal: AbortSignal,
  ) {
    this.processCommands?.cleanupSession(owner, event.sessionId);
    for (const task of this.runtime.tasks.list())
      if (
        task.owner === owner &&
        task.scope === "session" &&
        task.binding.sessionId === event.sessionId
      )
        this.runtime.tasks.invalidate(task.id);
    if (!this.runtime.sessionCleanupOwners().includes(owner))
      return Promise.resolve(true);
    return this.runtime.cleanupSession(owner, event, signal);
  }
  observeRun(
    event: import("@modera/contracts").CompletedRunObservation,
    generate: import("@modera/contracts").ObservationGenerator,
    signal?: AbortSignal,
    owner?: string,
  ) {
    return withOptionalRemoteOperations(() =>
      this.runtime.observeRun(event, generate, signal, owner),
    );
  }
  beginRunChanges(context: import("@modera/contracts").RunChangesContext) {
    if (isWorkspaceDisconnected(context.workspacePath))
      return Promise.resolve({ finish: async () => [], dispose() {} });
    return withOptionalRemoteOperations(async () => {
      const capture = await this.runtime.agent.runChanges.begin(context);
      return {
        finish: () => withOptionalRemoteOperations(() => capture.finish()),
        dispose: () => capture.dispose(),
      };
    });
  }
  observationSchedule(
    items: readonly { projectId: string; queuedAt: number; checkAt?: number }[],
  ) {
    this.runtime.observationSchedule(items);
  }
  collectContext(request: import("@modera/contracts").ContextRequest) {
    return withOptionalRemoteOperations(() =>
      this.toolRegistry.withContext(request, () =>
        this.runtime.context.collect(request),
      ),
    );
  }
  collectPromptSections(
    request: import("@modera/contracts").PromptSectionRequest,
  ) {
    return withOptionalRemoteOperations(() =>
      this.preparePromptSections(request),
    );
  }
  private async preparePromptSections(
    request: import("@modera/contracts").PromptSectionRequest,
  ) {
    if (request.workspacePath && request.projectId)
      this.activeSkillWorkspaces.set(request.sessionId, {
        projectId: request.projectId,
        sessionId: request.sessionId,
        path: request.workspacePath,
      });
    await this.refreshSkillDirectories(request.signal);
    await this.prepareConfiguration(request);
    await this.runtime.skills.prepare(request);
    const sections = await this.toolRegistry.withContext(request, () =>
      this.runtime.promptSections.collect(request),
    );
    if (!request.workspacePath?.startsWith("ssh://")) return sections;
    return [
      {
        owner: "host",
        id: "ssh-workspace",
        source: "SSH workspace",
        text: `The selected project is an SSH remote workspace. Project file tools and terminal commands operate on the server, while chat history and plugin storage stay on this desktop. terminal_execute uses POSIX /bin/sh -lc; use POSIX commands or invoke bash explicitly when needed. Do not use Windows drive paths or infer the server OS from the desktop OS. Use project-relative paths. Workspace handle: ${JSON.stringify(request.workspacePath.slice(0, 2048))}${isWorkspaceDisconnected(request.workspacePath) ? "\nThe SSH workspace is currently offline. Normal conversation and tools that do not access the server remain available. Optional remote project material was skipped. Report connection errors only for operations that need the server; do not require reconnection for unrelated requests or substitute a local workspace." : ""}`,
      },
      ...sections,
    ];
  }
  listOpeners(projectId?: string) {
    return this.runtime.openers.list(projectId);
  }
  openProjectWith(id: string, directory: string, projectId?: string) {
    return this.runtime.openers.open(id, directory, projectId);
  }
  backgroundTasks() {
    return this.runtime.backgroundTasks();
  }
  backgroundFailures() {
    return this.runtime.backgroundFailures();
  }
  dismissBackgroundFailure(id: string): void {
    this.runtime.dismissBackgroundFailure(id);
  }
  webPages:
    | ((
        owner: string,
        command: import("@modera/contracts").WebPageCommand,
        context: import("@modera/contracts").ToolContext,
      ) => Promise<unknown>)
    | undefined;
  panels:
    | ((
        owner: string,
        id: string,
        resource: string | undefined,
        context: import("@modera/contracts").ToolContext,
        close?: boolean,
      ) => Promise<void>)
    | undefined;
  readonly config: PluginConfigStore;
  async updateConfig(input: import("@modera/contracts").PluginConfigUpdate) {
    await this.config.update(input);
    await this.refresh();
    this.notify({ owner: input.id });
  }
  private sources = new Map<string, PluginSource>();
  /** Where each plugin came from. Presentation only: it grants nothing. */
  private origins = new Map<string, "bundled" | "installed">();
  private bundledSources = new Map<string, PluginSource>();
  private readonly grants: GrantLedger;
  private readonly trustedBundled = new Set<string>();
  private readonly profile: string;
  private readonly globalCompositionPath: string;
  private readonly defaultCompositionPath: string | undefined;
  private readonly overlayCompositionPath: string | undefined;
  private snapshot = new Map<string | null, ResolvedComposition>();
  frontend(owner: string, projectId: string, name: string, settings = false) {
    const source = this.sources.get(owner);
    const definition = source?.manifest.frontends?.[name];
    if (
      !(settings
        ? source?.manifest.settings?.frontend === name
        : this.runtime.available(owner, projectId)) ||
      !definition ||
      !source?.readFrontend
    )
      throw new Error("Frontend unavailable");
    return {
      entry: definition.entry,
      read: (path: string) => {
        if (
          !(settings
            ? this.sources.get(owner)?.manifest.settings?.frontend === name
            : this.runtime.available(owner, projectId))
        )
          throw new Error("Frontend disabled");
        return source.readFrontend!(name, path);
      },
    };
  }
  async themeBackground(
    owner: string,
    projectId: string,
  ): Promise<string | null> {
    const background = this.sources.get(owner)?.manifest.theme?.chatBackground;
    if (!background) return null;
    const asset = await this.frontend(
      owner,
      projectId,
      background.frontend,
    ).read(background.asset);
    if (!/^image\/(?:png|jpeg|webp)$/.test(asset.mime))
      throw new Error("Theme background must be an image");
    return `data:${asset.mime};base64,${Buffer.from(asset.body).toString("base64")}`;
  }
  /** Deliberately privileged: these bytes run in the host renderer after an exact-manifest grant. */
  async hostInjection(
    owner: string,
    projectId: string,
  ): Promise<{ script?: string; stylesheet?: string }> {
    const source = this.sources.get(owner);
    const injection = source?.manifest.hostInjection;
    if (
      !source ||
      !injection ||
      !this.isGranted(owner, source) ||
      !this.runtime.available(owner, projectId) ||
      !source.manifest.permissions.includes("host.inject")
    )
      throw new Error("Host injection unavailable");
    const read = async (path: string, mime: string) => {
      const asset = await this.frontend(
        owner,
        projectId,
        injection.frontend,
      ).read(path);
      if (asset.mime !== mime)
        throw new Error("Host injection asset type mismatch");
      return Buffer.from(asset.body).toString("utf8");
    };
    return {
      ...(injection.script
        ? { script: await read(injection.script, "text/javascript") }
        : {}),
      ...(injection.stylesheet
        ? { stylesheet: await read(injection.stylesheet, "text/css") }
        : {}),
    };
  }
  private listeners = new Set<
    (event: import("@modera/contracts").PluginUiChange) => void
  >();
  settingsList(
    projectId: string | null,
    sessionId?: string,
  ): ReturnType<PluginService["settingsListInContext"]> {
    if (projectId && sessionId)
      return this.toolRegistry.withContext(
        {
          projectId,
          sessionId,
          runId: "settings",
          signal: new AbortController().signal,
        },
        () => this.settingsListInContext(projectId),
      );
    return this.settingsListInContext(projectId);
  }
  private settingsListInContext(projectId: string | null) {
    return [...this.sources.values()].flatMap((source) =>
      source.manifest.settings &&
      this.runtime.available(source.manifest.id, projectId ?? undefined)
        ? [
            {
              ...source.manifest.settings,
              id: source.manifest.id,
              ...(source.manifest.icon ? { icon: source.manifest.icon } : {}),
              enabled: this.runtime.available(
                source.manifest.id,
                projectId ?? undefined,
              ),
            },
          ]
        : [],
    );
  }
  settingsAction(
    id: string,
    projectId: string | null,
    action: { id: string; value?: string },
    sessionId?: string,
    source?: { signal: AbortSignal; locale: string },
  ) {
    if (projectId && sessionId)
      return this.toolRegistry.withContext(
        {
          projectId,
          sessionId,
          runId: "settings",
          signal: new AbortController().signal,
        },
        () => this.runtime.settingsAction(id, projectId, action, source),
      );
    return this.runtime.settingsAction(id, projectId, action, source);
  }
  settingsSnapshot(
    id: string,
    projectId: string | null,
    locale = "en",
    sessionId?: string,
  ) {
    const source = this.sources.get(id);
    if (!source?.manifest.settings) throw new Error("Settings unavailable");
    return {
      title: localizeMetadata(source.manifest.settings, locale).title,
      children: [],
      data: {
        projectId,
        config: this.config.read(id, projectId, sessionId),
        fields: source.manifest.config ?? {},
        ...(source.manifest.permissions.includes("prompts.read")
          ? {
              pluginNames: Object.fromEntries(
                this.runtime
                  .list()
                  .map(({ manifest }) => [
                    manifest.id,
                    localizeMetadata(manifest, locale).name,
                  ]),
              ),
            }
          : {}),
        enabled: this.runtime.available(id, projectId ?? undefined),
      },
    };
  }
  onUiChanged(
    listener: (event: import("@modera/contracts").PluginUiChange) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private notify(event: import("@modera/contracts").PluginUiChange = {}): void {
    this.delegation?.stopUnavailable();
    for (const listener of this.listeners) listener(event);
  }
  uiList(projectId: string, sessionId?: string) {
    if (sessionId)
      return this.toolRegistry.withContext(
        {
          projectId,
          sessionId,
          runId: "ui",
          signal: new AbortController().signal,
        },
        () => this.runtime.ui.list(projectId),
      );
    return this.runtime.ui.list(projectId);
  }
  providerCatalog(context: import("@modera/contracts").ToolContext) {
    return this.runtime.providers.catalog(context);
  }
  selectProvider(
    id: string,
    version: number,
    provider: string | undefined,
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.runtime.providers.select(id, version, provider, context);
  }
  providerAvailable(
    owner: string,
    id: string,
    version: number,
    context: import("@modera/contracts").ToolContext,
    request: import("@modera/contracts").PluginUiRequest,
    allowed: readonly import("@modera/contracts").PluginCapabilityReference[],
    budget?: readonly import("@modera/contracts").PluginPermission[],
  ) {
    return this.runtime.providers.isAvailable(
      owner,
      id,
      version,
      context,
      request,
      allowed,
      budget,
    );
  }
  providerExecute(
    owner: string,
    id: string,
    version: number,
    input: unknown,
    context: import("@modera/contracts").ToolContext,
    request: import("@modera/contracts").PluginUiRequest,
    allowed: readonly import("@modera/contracts").PluginCapabilityReference[],
    budget?: readonly import("@modera/contracts").PluginPermission[],
  ) {
    return this.runtime.providers.execute(
      owner,
      id,
      version,
      input,
      context,
      request,
      allowed,
      budget,
    );
  }
  commandAvailable(
    owner: string,
    id: string,
    context: import("@modera/contracts").ToolContext,
    request: import("@modera/contracts").PluginUiRequest,
    allowed: readonly string[],
  ) {
    return this.runtime.commands.isAvailable(
      owner,
      id,
      context,
      request,
      allowed,
    );
  }
  executeHostCommand(
    id: string,
    input: unknown,
    context: import("@modera/contracts").ToolContext,
    locale = "en",
  ) {
    return this.runtime.commands.executeHost(id, input, context, {
      id: "host.navigation",
      sessionId: context.sessionId,
      locale,
    });
  }
  commandList(projectId: string, sessionId?: string) {
    if (sessionId)
      return this.toolRegistry.withContext(
        {
          projectId,
          sessionId,
          runId: "commands",
          signal: new AbortController().signal,
        },
        () => this.runtime.commands.list(projectId),
      );
    return this.runtime.commands.list(projectId);
  }
  commandExecute(id: string, projectId: string, sessionId: string) {
    return this.toolRegistry.withContext(
      {
        projectId,
        sessionId,
        runId: "commands",
        signal: new AbortController().signal,
      },
      () => this.runtime.commands.execute(id, projectId, sessionId),
    );
  }
  canSchedule(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.includes("runs.schedule") &&
      this.runtime.available(owner, projectId)
    );
  }
  canReadHistory(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.includes("history.read") &&
      this.runtime.available(owner, projectId)
    );
  }
  canReadWorkspace(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.some(
          (p) => p === "workspace.read" || p === "fs.read",
        ) && this.runtime.available(owner, projectId)
    );
  }
  canDelegate(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.includes("runs.delegate") &&
      this.runtime.available(owner, projectId)
    );
  }
  bindTerminal(
    request: import("@modera/contracts").PluginUiRequest,
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.runtime.ui.bindTerminal(request, context);
  }
  composerList(projectId: string) {
    return this.runtime.composer.list(projectId);
  }
  composerCall(
    id: string,
    operation: "search" | "execute" | "resolve" | "submit",
    request: import("@modera/contracts").ComposerRequest,
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.toolRegistry.withContext(context, () =>
      this.runtime.composer.call(id, operation, request, context),
    );
  }
  async uiRequest(
    request: import("@modera/contracts").PluginUiRequest,
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.toolRegistry.withContext(context, async () => {
      try {
        return await this.runtime.ui.request(request, context);
      } finally {
        if (
          request.action &&
          this.runtime.ui.actionChangesState(request.id, request.action.id)
        ) {
          const owner = this.runtime.ui
            .list(context.projectId ?? "")
            .find((item) => item.id === request.id)?.owner;
          this.notify({
            ...(owner ? { owner } : {}),
            sessionId: context.sessionId,
          });
        }
      }
    });
  }
  toolSlotCall(
    sourceKey: string,
    input: import("@modera/contracts").PluginSlotRequest,
    context: import("@modera/contracts").ToolContext,
    request: import("@modera/contracts").PluginUiRequest,
    readOnly: boolean,
  ) {
    const tool = this.toolRegistry
      .entries()
      .find((item) => item.contribution.definition.id === request.tool?.name);
    if (!tool || !this.runtime.available(tool.ownerPluginId, context.projectId))
      throw new Error("Tool provider unavailable");
    return this.toolRegistry.withContext(context, () =>
      this.runtime.slotInstances.call(
        {
          key: sourceKey,
          owner: "host",
          context,
          request,
          readOnly,
          accept: (match) =>
            match.owner === tool.ownerPluginId &&
            Array.isArray(match.contribution.content.toolNames) &&
            match.contribution.content.toolNames.includes(request.tool!.name),
        },
        input,
        (owner, module) =>
          this.hostRenderer(owner, context.projectId ?? "", module),
      ),
    );
  }
  slotCall(
    sourceKey: string,
    owner: string,
    input: import("@modera/contracts").PluginSlotRequest,
    context: import("@modera/contracts").ToolContext,
    request: import("@modera/contracts").PluginUiRequest,
  ) {
    return this.toolRegistry.withContext(context, () =>
      this.runtime.slotInstances.call(
        { key: sourceKey, owner, context, request },
        input,
        (contributor, module) =>
          this.hostRenderer(contributor, context.projectId ?? "", module),
      ),
    );
  }
  roleTaskCatalog(
    request: import("@modera/contracts").PluginUiRequest,
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.toolRegistry.withContext(context, () =>
      this.runtime.ui.roleTaskCatalog(request, context),
    );
  }
  async startRoleTask(
    request: import("@modera/contracts").PluginUiRequest,
    input: Parameters<
      NonNullable<
        import("@modera/contracts").PluginUiContribution["roleTasks"]
      >["start"]
    >[0],
    context: import("@modera/contracts").ToolContext,
  ) {
    return this.toolRegistry.withContext(context, async () => {
      try {
        return await this.runtime.ui.startRoleTask(request, input, context);
      } finally {
        const owner = this.runtime.ui
          .list(context.projectId ?? "")
          .find((item) => item.id === request.id)?.owner;
        this.notify({ ...(owner ? { owner } : {}) });
      }
    });
  }
  private prefs: Preferences = { installed: [] };
  private readonly runtime: PluginRuntime;
  readonly publicCapabilities: PublicCapabilityService;
  commandLocale(
    context: import("@modera/contracts").ToolContext,
  ): string | undefined {
    const current = this.runtime.commands.currentContext();
    return (
      this.runtime.commands.authority(context)?.request?.locale ??
      (current
        ? this.runtime.commands.authority(current)?.request?.locale
        : undefined)
    );
  }
  publicSource(
    owner: string,
    context: import("@modera/contracts").ToolContext,
    request: import("@modera/contracts").PluginUiRequest,
    window: BrowserWindow | undefined,
    viewId?: string,
    allowed?: readonly string[],
  ): PublicSource {
    const commandAuthority = this.runtime.commands.authority(context);
    request = commandAuthority?.request ?? request;
    context = Object.freeze({ ...context });
    request = structuredClone(request);
    const status = this.list(context.projectId ?? "").plugins.find(
      (p) => p.manifest.id === owner,
    );
    const taskSignal = this.toolRegistry.withContext(context, () =>
      this.runtime.scopeSignal(owner, context.projectId),
    );
    return {
      id: viewId ?? `${owner}:${context.projectId ?? ""}:${context.sessionId}`,
      owner,
      label: status?.manifest.name ?? owner,
      projectId: context.projectId,
      viewId,
      context,
      request,
      window,
      commandAuthority,
      taskSignal: AbortSignal.any([
        taskSignal,
        this.publicCapabilities.accountSignal,
      ]),
      signal: AbortSignal.any([
        context.signal,
        taskSignal,
        this.publicCapabilities.accountSignal,
        ...(window ? [this.publicCapabilities.windowSignal(window)] : []),
      ]),
      allowed,
      visible: () => !!window && !window.isDestroyed() && window.isFocused(),
      admits: (id) =>
        !!status?.manifest.declarations?.consumes?.host?.some(
          (c) => c.id === id,
        ) ||
        id === "pal.interaction" ||
        (id === "pal.notification" &&
          !!status?.manifest.permissions.includes("notifications.show")),
    };
  }
  publicCall(source: PublicSource, operation: string, input: unknown) {
    return this.toolRegistry.withContext(source.context, () =>
      this.publicCapabilities.call(source, operation, input),
    );
  }
  taskSnapshots() {
    const managed = this.runtime.tasks.list();
    return managed.concat(
      this.runtime
        .backgroundTasks()
        .filter((t) => !managed.some((m) => m.id === t.id))
        .map((t) => ({
          id: t.id,
          owner: t.owner,
          title: t.label,
          revision: 0,
          binding: { projectId: t.projectId, sessionId: t.sessionId },
          scope: "session" as const,
          status: t.stopping ? ("cancelling" as const) : ("running" as const),
          startedAt: t.startedAt,
          resultAvailable: false,
          cancellable: false,
        })),
    );
  }
  async taskResult(id: string) {
    const signal = this.publicCapabilities.accountSignal;
    if (this.runtime.tasks.revoked(id)) throw new Error("Task unavailable");
    const result = await cancellable(this.runtime.tasks.result(id), signal);
    signal.throwIfAborted();
    if (this.runtime.tasks.revoked(id)) throw new Error("Task unavailable");
    return result;
  }
  cancelTask(id: string) {
    return this.runtime.tasks.cancel(id);
  }
  dismissTask(id: string) {
    this.runtime.tasks.dismiss(id);
  }
  private readonly discoveryErrors = new Map<string, string>();
  private readonly discoveredSkills = new Map<
    string,
    {
      manifest: string;
      scopes: Map<string | null, number>;
      sessions: Set<string> | null;
    }
  >();
  private readonly activeSkillWorkspaces = new Map<
    string,
    { projectId: string; sessionId: string; path: string }
  >();
  private readonly configurationWorkspaces = new Map<string, string>();
  private readonly configurationSessions = new Set<string>();
  private readonly requestedConfigurationWorkspaces = new Map<
    string,
    { projectId: string; sessionId: string; path: string }
  >();
  private readonly skillScanErrors = new Set<string>();
  private readonly installingSkillDirectories = new Set<string>();
  reserveSkillDirectory(path: string) {
    const key = resolve(path).toLowerCase();
    this.installingSkillDirectories.add(key);
    return () => {
      this.installingSkillDirectories.delete(key);
    };
  }
  private queue = Promise.resolve();
  constructor(
    private readonly file: string,
    storageRoot: string,
    private readonly toolRegistry: ToolRegistry,
    /**
     * Sources supplied directly instead of discovered on disk. The product
     * passes none; tests and embedding use it. They receive no special
     * treatment: they are treated as installed and must still be selected by
     * composition like any other plugin.
     */
    private readonly supplied: readonly PluginSource[] = [],
    private readonly options: PluginServiceOptions = {},
  ) {
    this.profile = options.profile ?? "default";
    this.globalCompositionPath =
      options.globalComposition ?? join(dirname(file), COMPOSITION_FILE);
    this.defaultCompositionPath = options.defaultComposition;
    this.overlayCompositionPath = options.overlayComposition;
    this.grants = new GrantLedger(options.grantsFile ?? `${file}.grants.json`);
    this.config = new PluginConfigStore(
      this.globalCompositionPath,
      (id) => {
        const source = this.sources.get(id);
        if (!source)
          throw new HostError(
            "NOT_FOUND",
            "plugin-config",
            "Plugin not found",
            false,
          );
        return source.manifest;
      },
      {
        profile: this.profile,
        ...(this.defaultCompositionPath
          ? { defaultPath: this.defaultCompositionPath }
          : {}),
        ...(this.overlayCompositionPath
          ? { overlayPath: this.overlayCompositionPath }
          : {}),
        legacyFile: file + ".config.json",
        ...(options.projects ? { projects: options.projects } : {}),
        scopeRequested: (projectId, sessionId) => {
          if (projectId === "independent" && sessionId)
            this.configurationSessions.add(sessionId);
        },
        ...(options.configurationScopeCommitted
          ? { scopeCommitted: options.configurationScopeCommitted }
          : {}),
      },
    );
    this.runtime = new PluginRuntime(
      this.toolRegistry,
      (id, project) => this.enabled(id, project),
      async (id) => {
        await migratePluginStorage(storageRoot, id);
        const path = join(storageRoot, id);
        await mkdir(path, { recursive: true });
        return path;
      },
      (event) => this.notify(event),
      (id) => ({
        read: async (projectId, sessionId) =>
          this.config.fresh(
            id,
            projectId ?? null,
            sessionId ??
              (projectId === "independent"
                ? this.toolRegistry.currentContext()?.sessionId
                : undefined),
          ),
      }),
      (id) => ({
        execute: async (command, context) => {
          if (
            !this.runtime.available(id, context.projectId) ||
            !this.sources
              .get(id)
              ?.manifest.permissions.includes("browser.control")
          )
            throw new Error("Browser capability unavailable");
          if (
            command.type === "cdp" &&
            command.method === "DOM.setFileInputFiles" &&
            !this.sources
              .get(id)
              ?.manifest.permissions.includes("workspace.read")
          )
            throw new Error("Workspace read permission required");
          context.signal.throwIfAborted();
          if (!this.webPages) throw new Error("Browser host unavailable");
          return this.webPages(id, command, context);
        },
      }),
      (id, signal) =>
        localData(
          id,
          () => !signal.aborted,
          () =>
            !!this.sources
              .get(id)
              ?.manifest.permissions.includes("browser.control"),
          () =>
            !signal.aborted &&
            ["network.fetch", "fs.read", "fs.write"].every((permission) => {
              const permissions =
                this.sources.get(id)?.manifest.permissions ?? [];
              return (
                permissions.includes(
                  permission as import("@modera/contracts").PluginPermission,
                ) ||
                (permission === "fs.read" &&
                  permissions.includes("workspace.read")) ||
                (permission === "fs.write" &&
                  permissions.includes("workspace.write"))
              );
            }),
          (attachmentId, context) => {
            if (!this.imageAttachment)
              throw new Error("Image attachment host unavailable");
            return this.imageAttachment(attachmentId, context);
          },
          {
            connections: () =>
              this.imageCli?.connections() ?? Promise.resolve([]),
            generate: (input, context) => {
              if (!this.imageCli) throw new Error("CODEX_IMAGE_UNAVAILABLE");
              return this.imageCli.generate(input, context);
            },
          },
        ),
      {
        execute: (command, context) => {
          if (!this.history) throw new Error("History host unavailable");
          return this.history.execute(command, context);
        },
        executeOwned: (owner, command, context) => {
          if (!this.history?.executeOwned)
            throw new Error("Material history host unavailable");
          return this.history.executeOwned(owner, command, context);
        },
      },
      (owner, context, selection) => {
        if (!this.requestObservation)
          throw new Error("Observation host unavailable");
        return this.requestObservation(owner, context, selection);
      },
      {
        execute: (command, context) => {
          if (!this.revisions) throw new Error("Revision host unavailable");
          return this.revisions.execute(command, context);
        },
      },
      (id) => ({
        open: async (panelId, resource, context) => {
          if (!this.runtime.available(id, context.projectId))
            throw new Error("Panel capability unavailable");
          context.signal.throwIfAborted();
          if (!this.panels) throw new Error("Panel host unavailable");
          return this.panels(id, panelId, resource, context);
        },
        close: async (panelId, resource, context) => {
          if (!this.runtime.available(id, context.projectId))
            throw new Error("Panel capability unavailable");
          context.signal.throwIfAborted();
          if (!this.panels) throw new Error("Panel host unavailable");
          return this.panels(id, panelId, resource, context, true);
        },
      }),
      [
        {
          context: (entry) => ({
            commands: backendCommandClient({
              owner: entry.source.manifest.id,
              activation: entry.controller!.signal,
              registry: this.runtime.commands,
              current: () => this.toolRegistry.currentContext(),
              scope: (projectId) =>
                this.runtime.scopeSignal(entry.source.manifest.id, projectId),
              account: () => this.publicCapabilities.accountSignal,
              bindOperation: (id, signal) =>
                this.processCommands?.bindOperation(id, signal),
            }),
            processPort: ((activation) => (context, processId) => {
              activation.throwIfAborted();
              if (!this.processCommands)
                throw new Error("Process host unavailable");
              return this.processCommands.port(
                entry.source.manifest.id,
                processId,
                context,
              );
            })(entry.controller!.signal),
            public: (context) => {
              const window = BrowserWindow.getFocusedWindow() ?? undefined;
              const source = this.publicSource(
                entry.source.manifest.id,
                context,
                {
                  id: entry.source.manifest.id,
                  sessionId: context.sessionId,
                  locale: "zh-CN",
                  ...(context.projectId
                    ? { projectId: context.projectId }
                    : {}),
                },
                window,
              );
              return createPublicCapabilities(
                (operation, input) => this.publicCall(source, operation, input),
                (listener) => this.onUiChanged(() => listener()),
              );
            },
          }),
        },
        delegationExtension(() => this.delegation),
        desktopWindowsExtension(
          (id) => this.runtime.available(id),
          () => this.desktopWindows,
        ),
        notificationExtension(
          (id, projectId) => this.runtime.available(id, projectId),
          () => this.notifications,
        ),
        schedulingExtension(
          (id, projectId) => this.runtime.available(id, projectId),
          () => this.scheduling,
        ),
      ],
    );
    this.publicCapabilities = new PublicCapabilityService(
      this.runtime,
      async (owner, label, input, projectId) => {
        if (
          !this.runtime.available(owner, projectId) ||
          !this.list(projectId ?? "")
            .plugins.find((p) => p.manifest.id === owner)
            ?.manifest.permissions.includes("notifications.show")
        )
          return;
        return this.notifications?.publish(owner, label, input, projectId);
      },
      () => this.notifications,
    );
    this.runtime.agent.promptDocuments.preview = async (request) => {
      const binding = this.resolved(request.projectId)?.serviceBindings?.host
        ?.agent;
      const base = binding
        ? this.runtime.agent.promptDocuments.policy(
            binding.provider,
            request.projectId,
          )
        : undefined;
      if (!base)
        throw new Error(
          "The selected Agent does not publish an editable system policy",
        );
      const workspacePath = request.projectId
        ? this.options
            .projects?.()
            .find((project) => project.id === request.projectId)?.path
        : undefined;
      const context = {
        ...request,
        ...(workspacePath ? { workspacePath } : {}),
        sessionId: "prompt-preview",
        runId: "prompt-preview",
      };
      const owners = new Set(
        this.toolRegistry
          .entries()
          .filter(
            (tool) =>
              this.toolRegistry.enabled(tool.contribution.definition.id) &&
              this.runtime.available(tool.ownerPluginId, request.projectId) &&
              tool.contribution.definition.requiredPermissions.every(
                (permission) =>
                  this.sources
                    .get(tool.ownerPluginId)
                    ?.manifest.permissions.includes(permission),
              ),
          )
          .map((tool) => tool.ownerPluginId),
      );
      const guidance: import("@modera/contracts").PromptDocumentBlock[] = [
        ...owners,
      ]
        .sort()
        .flatMap((owner) => {
          const text = this.toolRegistry.guidance(owner);
          return text
            ? [
                {
                  owner,
                  id: "agentGuidance",
                  kind: "guidance" as const,
                  source: "plugin.json",
                  text,
                },
              ]
            : [];
        });
      const sections = await this.runtime.promptSections.collect(context);
      return [
        base,
        ...guidance,
        ...sections.map((section) => ({
          ...section,
          kind: "project" as const,
        })),
      ];
    };
  }
  async initialize(beforeActivate?: () => Promise<void>): Promise<void> {
    this.fileCommands = new FileCommandService(
      join(dirname(this.file), "plugin-file-grants.json"),
      (owner) => {
        const source = this.sources.get(owner);
        return source && manifestFingerprint(source.manifest);
      },
      this.options.importChatFile,
    );
    await this.fileCommands.initialize();
    this.fileCommands.register(this.runtime);
    const providerDefaults = new DefaultProviderStore(
      join(dirname(this.file), "default-providers.json"),
    );
    await providerDefaults.initialize();
    this.providerDelegations = new ProviderDelegationService(
      join(dirname(this.file), "provider-approvals.json"),
      this.publicCapabilities,
      (owner, locale) => {
        const manifest = this.sources.get(owner)?.manifest;
        return {
          label: manifest
            ? localizeMetadata(manifest, locale).name
            : locale.startsWith("zh")
              ? "对话"
              : "Conversation",
          fingerprint: manifest ? manifestFingerprint(manifest) : "host",
        };
      },
      () => this.notify(),
    );
    await this.providerDelegations.initialize();
    this.runtime.providers.configure({
      approve: (request) => this.providerDelegations!.approve(request),
      get: (id, version) => providerDefaults.get(id, version),
      set: (id, version, provider) =>
        providerDefaults.set(id, version, provider),
      choose: async (capability, providers, signal) => {
        signal.throwIfAborted();
        const parent =
          BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        if (!parent) throw new Error("Application window unavailable");
        const result = await dialog.showMessageBox(parent, {
          type: "question",
          message: capability.title,
          buttons: [...providers.map((item) => item.title), "取消 / Cancel"],
          cancelId: providers.length,
          noLink: true,
          signal,
          checkboxLabel: "设为默认 / Set as default",
          checkboxChecked: true,
        });
        signal.throwIfAborted();
        const provider = providers[result.response];
        return provider
          ? { id: provider.id, remember: result.checkboxChecked }
          : undefined;
      },
      changed: () => this.notify(),
    });
    registerFileNavigation(this.runtime);
    registerBrowserNavigation(this.runtime);
    registerClipboardCommands(this.runtime, (text) =>
      clipboard.writeText(text),
    );
    this.processCommands = new ProcessCommandService(
      this.runtime,
      () => this.publicCapabilities.accountSignal,
      undefined,
      async (context) => {
        const project = this.options
          .projects?.()
          .find((p) => p.id === context.projectId);
        if (!project) return false;
        const path =
          context.sessionId && this.options.configurationWorkspace
            ? await this.options
                .configurationWorkspace(project.id, context.sessionId)
                .catch(() => undefined)
            : project.path;
        return !!path && path === context.workspacePath;
      },
    );
    this.processCommands.register();
    await this.config.initialize();
    await this.grants.initialize();
    this.prefs = await readJson(this.file, { installed: [] });
    for (const id of this.prefs.pendingCompositionDisable ?? []) {
      try {
        await this.settleCompositionDisable(id);
      } catch (cause) {
        console.error(
          "[PluginService] deferred composition disable failed",
          id,
          cause,
        );
      }
    }
    for (const id of this.prefs.pendingGrantRevocation ?? []) {
      try {
        await this.settleGrantRevocation(id);
      } catch (cause) {
        console.error(
          "[PluginService] deferred grant revocation failed",
          id,
          cause,
        );
      }
    }
    for (const id of this.prefs.pendingConfigCleanup ?? []) {
      try {
        await this.settleConfigCleanup(id);
      } catch (cause) {
        console.error(
          "[PluginService] deferred config cleanup failed",
          id,
          cause,
        );
      }
    }
    for (const source of this.supplied) this.register(source, "installed");
    for (const source of this.options.bundledSkills ?? []) {
      if (
        source.manifest.kind !== "skill" ||
        source.manifest.main !== "SKILL.md" ||
        source.manifest.permissions.length
      )
        throw new Error(
          "Bundled skill must be a permission-free SKILL.md resource",
        );
      this.register(source, "bundled");
    }
    const scanned = await scanPluginDirectories(
      this.options.pluginDirectories ?? [],
    );
    for (const error of scanned.errors)
      this.discoveryErrors.set(error.id, error.message);
    for (const source of scanned.sources) {
      if (this.prefs.removedBundled?.includes(source.manifest.id)) continue;
      if (
        source.resourcePath &&
        this.options.optionalDirectories?.includes(
          basename(source.resourcePath),
        )
      ) {
        if (
          !this.prefs.legacyAdopted?.includes(source.manifest.id) &&
          !this.prefs.installed.some((item) => item.id === source.manifest.id)
        ) {
          try {
            const files = await readPackageTree(source.resourcePath);
            const hash = treeDigest(files);
            const target = join(
              dirname(this.file),
              "plugin-market",
              "packages",
              source.manifest.id,
              hash,
            );
            const staging = `${target}.${randomUUID()}.tmp`;
            try {
              await mkdir(staging, { recursive: true });
              for (const [path, content] of Object.entries(files)) {
                await mkdir(dirname(join(staging, path)), { recursive: true });
                await writeFile(join(staging, path), content, { flag: "wx" });
              }
              try {
                await rename(staging, target);
              } catch (error) {
                const existing = await lstat(target).catch(() => undefined);
                if (
                  !["EEXIST", "ENOTEMPTY", "EPERM"].includes(
                    (error as NodeJS.ErrnoException).code ?? "",
                  ) ||
                  !existing?.isDirectory() ||
                  existing.isSymbolicLink()
                )
                  throw error;
              }
              const next = {
                ...this.prefs,
                legacyAdopted: [
                  ...(this.prefs.legacyAdopted ?? []),
                  source.manifest.id,
                ],
                installed: [
                  ...this.prefs.installed,
                  {
                    id: source.manifest.id,
                    directory: target,
                    manifest: JSON.stringify(source.manifest),
                    kind: "plugin" as const,
                    package: {
                      digest: hash,
                      treeDigest: hash,
                      version: source.manifest.version,
                      source: "legacy-bundled",
                      installedAt: new Date().toISOString(),
                    },
                  },
                ],
              };
              await writeJson(this.file, next);
              this.prefs = next;
            } finally {
              await rm(staging, { recursive: true, force: true });
            }
          } catch (cause) {
            this.discoveryErrors.set(
              source.manifest.id,
              `Optional plugin migration failed: ${String(cause)}`,
            );
          }
        }
        continue;
      }
      if (this.sources.has(source.manifest.id)) {
        this.discoveryErrors.set(
          source.manifest.id,
          "Plugin id already provided by another plugin directory",
        );
        continue;
      }
      this.register(source, "bundled");
      this.bundledSources.set(source.manifest.id, source);
    }
    // A market plugin can become app-shipped in a later release. Prefer the
    // shipped copy while retaining its settings and plugin-owned data.
    const installed = this.prefs.installed.filter((record) => {
      const bundled = this.bundledSources.get(record.id);
      if (!bundled) return this.origins.get(record.id) !== "bundled";
      const version = (value: string) => value.split(".").map(Number);
      const a = version(record.package?.version ?? "0.0.0"),
        b = version(bundled.manifest.version);
      const difference = a.map((n, i) => n - b[i]!).find((n) => n !== 0) ?? 0;
      return !!record.package && difference > 0;
    });
    if (installed.length !== this.prefs.installed.length) {
      this.prefs = { ...this.prefs, installed };
      await writeJson(this.file, this.prefs);
    }
    for (const record of this.prefs.installed) {
      if (record.kind === "skill" && isWorkspaceDisconnected(record.directory))
        continue;
      try {
        const source = await (record.kind === "skill"
          ? localSkillSource(
              record.directory,
              undefined,
              JSON.parse(record.manifest).skills?.[0]?.invocationId,
            )
          : localPluginSource(
              record.directory,
              record.revision?.digest,
              record.package?.treeDigest,
            ));
        if (source.manifest.id !== record.id)
          throw new Error("Plugin ID changed; re-import required");
        const previousManifest = JSON.parse(record.manifest);
        // Older standalone skills had no rootPath metadata. Preserve their import identity.
        if (
          record.kind === "skill" &&
          previousManifest.skills?.[0] &&
          !previousManifest.skills[0].rootPath
        )
          previousManifest.skills[0].rootPath =
            source.manifest.skills?.[0]?.rootPath;
        if (
          JSON.stringify(source.manifest) !== JSON.stringify(previousManifest)
        )
          throw new Error(
            "Plugin manifest changed; remove and re-import before enabling",
          );
        if (this.bundledSources.has(record.id)) {
          await this.runtime.remove(record.id);
          this.sources.delete(record.id);
        }
        this.register(source, "installed");
      } catch (cause) {
        const fallback = this.bundledSources.get(record.id);
        if (fallback && !this.sources.has(record.id))
          this.register(fallback, "bundled");
        this.discoveryErrors.set(record.id, String(cause));
      }
    }
    for (const [id, directory] of Object.entries(
      this.options.trustedBundled ?? {},
    )) {
      const source = this.bundledSources.get(id) ?? this.sources.get(id);
      const expected = await realpath(directory).catch(() => undefined);
      if (source && source.resourcePath === expected)
        this.trustedBundled.add(id);
    }
    await this.migrateLegacyEnablement();
    await this.refresh();
    await beforeActivate?.();
    await this.reconcile();
    this.runtime.skills.setContextFilter((id, context) =>
      this.skillVisible(id, context.projectId, context.sessionId),
    );
    this.runtime.skills.setRefreshContext((context) =>
      this.refreshSkillDirectories(context.signal),
    );
    await this.refreshSkillDirectories();
  }
  /** Refresh before each model request, including the step following a terminal install. */
  private refreshSkillDirectories(signal?: AbortSignal): Promise<void> {
    return this.serialize(() =>
      withOptionalRemoteOperations(() => this.scanSkillDirectories(signal)),
    );
  }
  /** Called only within the service mutation queue. */
  private async scanSkillDirectories(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let changed = await this.refreshImportedSkills(signal);
    if (!this.options.skillDirectories) {
      if (changed) {
        await this.refresh();
        await this.reconcile();
      }
      return;
    }
    const found = new Map<
      string,
      {
        source: PluginSource;
        scopes: Map<string | null, number>;
        sessions: Set<string>;
        shared: boolean;
      }
    >();
    for (const key of this.skillScanErrors) this.discoveryErrors.delete(key);
    this.skillScanErrors.clear();
    const projects = this.options.projects?.() ?? [];
    const workspaces = new Map(
      ((await this.options.skillWorkspaces?.()) ?? []).map((item) => [
        item.sessionId,
        item,
      ]),
    );
    for (const [id, item] of this.activeSkillWorkspaces) {
      if (
        !this.options.skillWorkspaces ||
        workspaces.has(id) ||
        item.projectId !== "independent"
      )
        workspaces.set(id, item);
      else this.activeSkillWorkspaces.delete(id);
    }
    const roots: {
      path: string;
      scope: string | null;
      sessionId?: string;
    }[] = [
      ...this.options.skillDirectories!.map((path) => ({
        path,
        scope: null as string | null,
      })),
      ...projects.flatMap((project) => [
        { path: join(project.path, ".agents", "skills"), scope: project.id },
        { path: join(project.path, ".modera", "skills"), scope: project.id },
      ]),
      ...[...workspaces.values()]
        .filter(
          (item) =>
            item.path !==
            projects.find((project) => project.id === item.projectId)?.path,
        )
        .flatMap((item) => [
          {
            path: join(item.path, ".agents", "skills"),
            scope: item.projectId,
            sessionId: item.sessionId,
          },
          {
            path: join(item.path, ".modera", "skills"),
            scope: item.projectId,
            sessionId: item.sessionId,
          },
        ]),
    ];
    for (const [precedence, root] of roots.entries()) {
      const scan = await scanSkillDirectory(root.path, signal);
      for (const [path, message] of scan.errors) {
        const key = `skill-directory:${path}`;
        this.discoveryErrors.set(key, message);
        this.skillScanErrors.add(key);
      }
      for (const source of scan.sources) {
        const id = source.manifest.id;
        const rootPath = source.manifest.skills?.[0]?.rootPath;
        if (
          rootPath &&
          this.installingSkillDirectories.has(
            resolve(rootPath).toLowerCase(),
          ) &&
          !this.discoveredSkills.has(id)
        )
          continue;
        // An explicit import retains its existing identity, settings and grant flow.
        if (this.sources.has(id) && !this.discoveredSkills.has(id)) continue;
        const entry = found.get(id) ?? {
          source,
          scopes: new Map<string | null, number>(),
          sessions: new Set<string>(),
          shared: false,
        };
        if (root.sessionId) entry.sessions.add(root.sessionId);
        else entry.shared = true;
        entry.scopes.set(root.scope, precedence);
        found.set(id, entry);
      }
    }
    signal?.throwIfAborted();
    for (const [id, previous] of this.discoveredSkills) {
      const next = found.get(id);
      if (next && previous.manifest === JSON.stringify(next.source.manifest))
        continue;
      await this.runtime.remove(id);
      this.sources.delete(id);
      this.origins.delete(id);
      this.discoveredSkills.delete(id);
      changed = true;
    }
    for (const [id, entry] of found) {
      const previous = this.discoveredSkills.get(id);
      if (!previous) {
        this.register(entry.source, "installed");
        changed = true;
      } else if (
        JSON.stringify([...previous.scopes].sort()) !==
          JSON.stringify([...entry.scopes].sort()) ||
        JSON.stringify(
          previous.sessions ? [...previous.sessions].sort() : null,
        ) !== JSON.stringify(entry.shared ? null : [...entry.sessions].sort())
      )
        changed = true;
      this.discoveredSkills.set(id, {
        manifest: JSON.stringify(entry.source.manifest),
        scopes: entry.scopes,
        sessions: entry.shared ? null : entry.sessions,
      });
    }
    if (changed) {
      await this.refresh();
      await this.reconcile();
    }
  }
  /** Imported skills are data-only files, so metadata edits can refresh without re-importing code. */
  private async refreshImportedSkills(signal?: AbortSignal): Promise<boolean> {
    let changed = false;
    const installed = [...this.prefs.installed];
    for (const [index, record] of installed.entries()) {
      if (record.kind !== "skill") continue;
      signal?.throwIfAborted();
      if (isWorkspaceDisconnected(record.directory)) continue;
      try {
        const previous = JSON.parse(record.manifest);
        const source = await localSkillSource(
          record.directory,
          undefined,
          previous.skills?.[0]?.invocationId,
        );
        if (source.manifest.id !== record.id)
          throw new Error("Skill directory changed; re-import required");
        const manifest = JSON.stringify(source.manifest);
        const current = this.sources.get(record.id);
        if (current && JSON.stringify(current.manifest) === manifest) continue;
        // This factory cannot supply code or permissions. Transfer only a prior exact grant.
        const granted = this.grants.isGranted(record.id, previous);
        if (current) await this.runtime.remove(record.id);
        this.sources.delete(record.id);
        this.origins.delete(record.id);
        this.register(source, "installed");
        if (granted) await this.grants.grant(record.id, source.manifest);
        installed[index] = { ...record, manifest };
        this.discoveryErrors.delete(record.id);
        changed = true;
      } catch (cause) {
        signal?.throwIfAborted();
        if (this.sources.has(record.id)) {
          await this.runtime.remove(record.id);
          this.sources.delete(record.id);
          this.origins.delete(record.id);
          changed = true;
        }
        this.discoveryErrors.set(record.id, String(cause));
      }
    }
    if (
      installed.some((record, index) => record !== this.prefs.installed[index])
    )
      await this.savePreferences({ ...this.prefs, installed });
    return changed;
  }
  /**
   * Carries enablement from the pre-composition format into the layers, once.
   * Confirmed plugins are recorded as granted so an upgrade does not demand
   * that every user re-approve what they already turned on.
   */
  private async migrateLegacyEnablement(): Promise<void> {
    const legacyGlobal = this.prefs.global;
    const legacyProjects = this.prefs.projects;
    if (!legacyGlobal && !legacyProjects) return;
    const adopted: Record<string, string> = {};
    for (const [id, enabled] of Object.entries(legacyGlobal ?? {}))
      if (enabled) await this.writeLayer(this.globalCompositionPath, id, true);
    for (const [projectId, scope] of Object.entries(legacyProjects ?? {})) {
      const project = this.projectPath(projectId);
      if (!project) continue;
      for (const [id, enabled] of Object.entries(scope)) {
        if (!enabled) continue;
        await this.writeLayer(await this.config.target(projectId), id, true);
      }
    }
    for (const [id, enabled] of Object.entries(legacyGlobal ?? {})) {
      const source = this.sources.get(id);
      if (enabled && source) adopted[id] = manifestFingerprint(source.manifest);
    }
    for (const scope of Object.values(legacyProjects ?? {}))
      for (const [id, enabled] of Object.entries(scope)) {
        const source = this.sources.get(id);
        if (enabled && source)
          adopted[id] = manifestFingerprint(source.manifest);
      }
    await this.grants.adopt(adopted);
    const next: Preferences = {
      ...this.prefs,
      installed: this.prefs.installed,
    };
    delete next.global;
    delete next.projects;
    await writeJson(this.file, next);
    this.prefs = next;
  }
  private register(
    source: PluginSource,
    origin: "bundled" | "installed",
  ): void {
    this.runtime.add(source);
    this.sources.set(source.manifest.id, source);
    this.origins.set(source.manifest.id, origin);
  }
  private async savePreferences(next: Preferences): Promise<void> {
    await writeJson(this.file, next);
    this.prefs = next;
  }
  private uninstallAwaitingRuntimeRemoval(id: string): boolean {
    return (
      this.sources.has(id) &&
      !this.prefs.installed.some((item) => item.id === id) &&
      !!(
        this.prefs.pendingCompositionDisable?.includes(id) ||
        this.prefs.pendingGrantRevocation?.includes(id)
      )
    );
  }
  private async settleConfigCleanup(id: string): Promise<void> {
    if (!this.prefs.pendingConfigCleanup?.includes(id)) return;
    await this.config.forget({ pluginId: id });
    const next: Preferences = {
      ...this.prefs,
      pendingConfigCleanup: this.prefs.pendingConfigCleanup.filter(
        (pending) => pending !== id,
      ),
    };
    await writeJson(this.file, next);
    this.prefs = next;
  }
  private async settleGrantRevocation(id: string): Promise<void> {
    if (!this.prefs.pendingGrantRevocation?.includes(id)) return;
    await this.grants.revoke(id);
    const next: Preferences = {
      ...this.prefs,
      pendingGrantRevocation: this.prefs.pendingGrantRevocation.filter(
        (pending) => pending !== id,
      ),
    };
    await writeJson(this.file, next);
    this.prefs = next;
  }
  private async settleCompositionDisable(id: string): Promise<void> {
    if (!this.prefs.pendingCompositionDisable?.includes(id)) return;
    await this.writeLayer(this.globalCompositionPath, id, false);
    // A project-level `true` outranks the global `false`. Clear every known
    // override before considering the uninstall cleanup complete. The pending
    // marker remains durable if any layer fails and replay is idempotent.
    for (const project of this.options.projects?.() ?? [])
      if (project.id !== "independent")
        await this.writeLayer(await this.config.target(project.id), id, null);
    for (const sessionId of this.configurationSessions)
      await this.writeLayer(
        await this.config.target("independent", sessionId),
        id,
        null,
      );
    const next: Preferences = {
      ...this.prefs,
      pendingCompositionDisable: this.prefs.pendingCompositionDisable.filter(
        (pending) => pending !== id,
      ),
    };
    await writeJson(this.file, next);
    this.prefs = next;
  }
  async hostRenderer(
    owner: string,
    projectId: string,
    name: string,
  ): Promise<string> {
    const source = this.sources.get(owner);
    const definition = source?.manifest.hostRenderers?.[name];
    if (
      !(
        (this.trustedBundled.has(owner) &&
          this.origins.get(owner) === "bundled") ||
        (!!source?.manifest.hostRenderers && this.isGranted(owner, source)) ||
        (owner.startsWith("modera.") &&
          this.prefs.installed.find((item) => item.id === owner)?.package
            ?.repository === `modera-ai/plugin-${owner.slice(7)}` &&
          !!source &&
          this.isGranted(owner, source))
      ) ||
      !this.runtime.available(owner, projectId) ||
      !definition ||
      !source?.readFrontend
    )
      throw new Error("Trusted host renderer unavailable");
    const asset = await source.readFrontend(name, definition.entry);
    if (
      asset.mime !== "text/javascript" ||
      asset.body.byteLength > HOST_RENDERER_ASSET_MAX_BYTES
    )
      throw new Error("Invalid host renderer module");
    return new TextDecoder().decode(asset.body);
  }
  private isGranted(id: string, source: PluginSource): boolean {
    if (this.development.get(id)?.source === source) return true;
    if (
      this.prefs.pendingCompositionDisable?.includes(id) ||
      this.prefs.pendingGrantRevocation?.includes(id) ||
      this.prefs.pendingConfigCleanup?.includes(id)
    )
      return false;
    return (
      this.discoveredSkills.has(id) ||
      (this.origins.get(id) === "bundled" &&
        source.manifest.kind === "skill" &&
        source.manifest.main === "SKILL.md" &&
        !source.manifest.permissions.length) ||
      (this.trustedBundled.has(id) && this.origins.get(id) === "bundled") ||
      this.grants.isGranted(id, source.manifest)
    );
  }
  private projectPath(projectId: string): string | undefined {
    return this.options.projects?.().find((item) => item.id === projectId)
      ?.path;
  }
  async configurationDirectory(
    projectId: string,
    sessionId?: string,
  ): Promise<string | undefined> {
    if (!sessionId)
      return projectId !== "independent"
        ? this.projectPath(projectId)
        : undefined;
    if (this.options.configurationWorkspace) {
      const path = await this.options.configurationWorkspace(
        projectId,
        sessionId,
      );
      if (path)
        this.requestedConfigurationWorkspaces.set(sessionId, {
          projectId,
          sessionId,
          path,
        });
      return path;
    }
    if (projectId !== "independent") return this.projectPath(projectId);
    const workspaces = await this.options.skillWorkspaces?.();
    if (workspaces)
      return workspaces.find(
        (item) => item.projectId === projectId && item.sessionId === sessionId,
      )?.path;
    const active = this.activeSkillWorkspaces.get(sessionId);
    return active?.projectId === projectId ? active.path : undefined;
  }
  async prepareConfiguration(context: import("@modera/contracts").ToolContext) {
    await this.serialize(async () => {
      await this.refresh();
      await this.reconcile();
    });
  }
  private async writeLayer(
    path: string,
    id: string,
    enabled: boolean | null,
  ): Promise<void> {
    await setLayerEnabled(path, this.profile, id, enabled);
  }
  /**
   * Re-reads every layer and caches the result. `enabled` must stay synchronous
   * because the runtime consults it on every availability check, so resolution
   * happens here and is only ever read from the snapshot.
   */
  async refresh(): Promise<void> {
    if (this.options.projects) {
      const projects = this.options.projects();
      const workspaces = new Map<string, Promise<string | undefined>>();
      for (const task of this.runtime.tasks.list()) {
        const project = projects.find((p) => p.id === task.binding.projectId);
        if (task.binding.projectId && !project) {
          this.runtime.tasks.invalidate(task.id);
          continue;
        }
        if (!task.binding.workspacePath || !project) continue;
        let path = project.path;
        if (task.binding.sessionId && this.options.configurationWorkspace) {
          const key = `${project.id}:${task.binding.sessionId}`;
          if (!workspaces.has(key))
            workspaces.set(
              key,
              this.options
                .configurationWorkspace(project.id, task.binding.sessionId)
                .catch(() => undefined),
            );
          const resolved = await workspaces.get(key);
          if (!resolved) {
            this.runtime.tasks.invalidate(task.id);
            continue;
          }
          path = resolved;
        }
        if (path !== task.binding.workspacePath)
          this.runtime.tasks.invalidate(task.id);
      }
      for (const binding of this.processCommands?.bindings() ?? []) {
        const project = projects.find((p) => p.id === binding.projectId);
        const path =
          project && binding.sessionId && this.options.configurationWorkspace
            ? await this.options
                .configurationWorkspace(project.id, binding.sessionId)
                .catch(() => undefined)
            : project?.path;
        if (!path || path !== binding.workspacePath)
          this.processCommands?.invalidate(binding.id);
      }
    }
    const next = new Map<string | null, ResolvedComposition>();
    next.set(null, await this.resolveScope(null));
    for (const project of this.options.projects?.() ?? [])
      if (project.id !== "independent")
        next.set(project.id, await this.resolveScope(project.id));
    const workspaces = [
      ...((await this.options.skillWorkspaces?.()) ?? [
        ...this.activeSkillWorkspaces.values(),
      ]),
    ];
    for (const [sessionId, item] of this.requestedConfigurationWorkspaces) {
      const path = await this.options
        .configurationWorkspace?.(item.projectId, sessionId)
        .catch(() => undefined);
      if (!path) this.requestedConfigurationWorkspaces.delete(sessionId);
      else if (
        !workspaces.some((workspace) => workspace.sessionId === sessionId)
      )
        workspaces.push({ ...item, path });
    }
    this.configurationWorkspaces.clear();
    for (const workspace of workspaces)
      this.configurationWorkspaces.set(workspace.sessionId, workspace.path);
    for (const workspace of workspaces.filter(
      (item) => item.projectId === "independent",
    ))
      next.set(
        configurationScopeKey("independent", workspace.sessionId),
        await this.resolveScope("independent", workspace.sessionId),
      );
    for (const sessionId of this.configurationSessions)
      next.set(
        configurationScopeKey("independent", sessionId),
        await this.resolveScope("independent", sessionId),
      );
    this.snapshot = next;
    this.config.retainScopes(
      new Set([...next.keys()].map((key) => key ?? "global")),
    );
  }
  private async resolveScope(
    projectId: string | null,
    sessionId?: string,
  ): Promise<ResolvedComposition> {
    const layers = await this.config.refresh(projectId, sessionId);
    if (
      this.sources.has("modera.filesystem") &&
      !this.sources.has("modera.workspace")
    ) {
      for (const layer of layers) {
        for (const profile of Object.values(layer.document?.profiles ?? {})) {
          const plugins = profile.plugins;
          if (plugins && "modera.workspace" in plugins) {
            plugins["modera.filesystem"] ??= plugins["modera.workspace"];
            delete plugins["modera.workspace"];
          }
        }
      }
    }
    // Scoped config keeps its own revision-checked editor; composition only
    // reads the outcome so there is a single place that decides a value.
    const withConfig: CompositionLayer[] = layers.map((layer) => {
      const profile = layer.document?.profiles?.[this.profile];
      if (!profile) return layer;
      const plugins = { ...profile.plugins };
      if (layer.level === "project")
        for (const [owner, entry] of Object.entries(plugins))
          if (this.sources.get(owner)?.manifest.configScope === "global") {
            const { config: _config, ...rest } = entry;
            plugins[owner] = rest;
          }
      for (const [skillId, value] of Object.entries(profile.skills ?? {}))
        for (const [owner, source] of this.sources)
          if (
            source.manifest.kind === "skill" &&
            this.managedSkillVisible(
              owner,
              projectId ?? undefined,
              sessionId,
            ) &&
            source.manifest.skills?.[0]?.invocationId === skillId
          )
            plugins[owner] = { ...plugins[owner], ...value };
      return {
        ...layer,
        document: {
          ...layer.document!,
          profiles: {
            ...layer.document!.profiles,
            [this.profile]: { ...profile, plugins },
          },
        },
      };
    });
    if (this.development.size)
      withConfig.unshift({
        level: "default",
        path: "development bridge",
        document: {
          version: 1,
          profiles: {
            [this.profile]: {
              plugins: Object.fromEntries(
                [...this.development.keys()].map((id) => [
                  id,
                  { enabled: true },
                ]),
              ),
            },
          },
        },
      });
    const fields = Object.fromEntries(
      [...this.sources].map(([id, source]) => [
        id,
        source.manifest.config ?? {},
      ]),
    );
    const granted = new Set(
      [...this.sources]
        .filter(([id, source]) => this.isGranted(id, source))
        .map(([id]) => id),
    );
    const resolved = resolveComposition({
      profile: this.profile,
      layers: [
        ...(this.discoveredSkills.size
          ? [
              {
                level: "default" as const,
                path: "skill-directories",
                document: {
                  version: 1 as const,
                  profiles: {
                    [this.profile]: {
                      plugins: Object.fromEntries(
                        [...this.discoveredSkills].map(([id, item]) => [
                          id,
                          {
                            enabled:
                              item.scopes.has(null) ||
                              item.scopes.has(projectId),
                          },
                        ]),
                      ),
                    },
                  },
                },
              },
            ]
          : []),
        ...withConfig,
      ],
      known: [...this.sources.keys()],
      activationScopes: Object.fromEntries(
        [...this.sources].map(([id, source]) => [
          id,
          source.manifest.activationScope,
        ]),
      ),
      granted,
      fields,
    });
    const ignoredEndpoints = layers
      .filter((layer) => layer.level === "project")
      .flatMap((layer) =>
        Object.entries(layer.document?.profiles?.[this.profile]?.mcp ?? {})
          .filter(
            ([, entry]) => entry.name !== undefined || entry.url !== undefined,
          )
          .map(([id]) => ({
            level: "project" as const,
            message: `MCP endpoint ${id}: name and URL belong in the global configuration; this workspace only overrides enabled.`,
          })),
      );
    return {
      ...resolved,
      warnings: [...resolved.warnings, ...ignoredEndpoints],
    };
  }
  /** The resolved view for a scope, falling back to the machine-wide one. */
  private resolved(projectId?: string): ResolvedComposition | undefined {
    const context = this.toolRegistry.currentContext();
    const key =
      projectId === "independent" && context?.projectId === projectId
        ? configurationScopeKey(projectId, context.sessionId)
        : projectId;
    return (
      (key ? this.snapshot.get(key) : undefined) ?? this.snapshot.get(null)
    );
  }
  readonly createAgent: import("@modera/contracts").AgentRuntimeFactory = (
    dependencies,
  ) =>
    serviceAgentFactory(
      this.runtime.services,
      (projectId) => this.resolved(projectId)?.serviceBindings?.host?.agent,
    )({
      ...dependencies,
      transformPromptDocument: (blocks, request) =>
        withOptionalRemoteOperations(async () => {
          if (!this.runtime.agent.promptDocuments.hasEditor(request.projectId))
            return dependencies.transformPromptDocument?.(blocks, request);
          const transformed =
            await this.runtime.agent.promptDocuments.transform(blocks, request);
          return dependencies.transformPromptDocument
            ? dependencies.transformPromptDocument(transformed, request)
            : transformed;
        }),
    });

  /** Inspect the resolved composition, including provenance, for `dump`. */
  dump(projectId?: string): unknown {
    const resolved = this.resolved(projectId);
    return resolved ? dumpComposition(resolved) : undefined;
  }
  list(projectId: string, sessionId?: string) {
    if (sessionId || projectId === "independent")
      return this.toolRegistry.withContext(
        {
          projectId,
          sessionId: sessionId ?? "settings",
          runId: "settings",
          signal: new AbortController().signal,
        },
        () => this.listInContext(projectId),
      );
    return this.listInContext(projectId);
  }
  private listInContext(projectId: string): {
    plugins: PluginStatus[];
    errors: { id: string; message: string }[];
    configurationDiagnostics: {
      level: CompositionLayer["level"];
      severity: "error" | "warning";
      message: string;
    }[];
  } {
    const global = this.resolved();
    const scoped = this.resolved(projectId);
    return {
      plugins: this.runtime
        .list()
        .filter(
          (item) =>
            item.manifest.kind !== "skill" ||
            this.skillVisible(item.manifest.id, projectId),
        )
        .map((item) => {
          const id = item.manifest.id;
          const globalEntry = global?.plugins[id];
          const scopedEntry = scoped?.plugins[id];
          const source = this.sources.get(id);
          const granted = source ? this.isGranted(id, source) : false;
          return {
            ...item,
            ...(this.prefs.installed.find((record) => record.id === id)?.package
              ? {
                  package: this.prefs.installed.find(
                    (record) => record.id === id,
                  )!.package!,
                }
              : {}),
            ...(this.prefs.installed.find((record) => record.id === id)
              ?.revision
              ? {
                  revisionId: this.prefs.installed.find(
                    (record) => record.id === id,
                  )!.revision!.id,
                }
              : {}),
            origin: this.origins.get(id) ?? "installed",
            ...(this.origins.get(id) === "installed" &&
            this.bundledSources.has(id)
              ? {
                  bundledVersion: this.bundledSources.get(id)!.manifest.version,
                }
              : {}),
            dependents: this.dependents(id),
            removable:
              this.origins.get(id) === "installed" ||
              !!(
                source?.resourcePath &&
                this.options.removableDirectories?.includes(
                  basename(source.resourcePath),
                )
              ),
            enabled: globalEntry?.enabled ?? false,
            enabledSource: globalEntry?.enabledSource ?? "default",
            granted,
            pendingGrant: (scopedEntry?.enabled ?? false) && !granted,
            globalEnabled: globalEntry?.enabled ?? false,
            projectOverride:
              scopedEntry?.enabledSource === "project"
                ? (scopedEntry.enabled ?? null)
                : null,
            effectiveEnabled: this.runtime.available(id, projectId),
            issues: [...(scopedEntry?.issues ?? [])],
          };
        }),
      errors: [...this.discoveryErrors].map(([id, message]) => ({
        id,
        message,
      })),
      configurationDiagnostics: this.compositionWarnings(projectId),
    };
  }
  /** Read prepared state. A new scope is admitted once; explicit rescan stays separate. */
  async readCatalog(projectId: string, sessionId?: string, refresh = false) {
    const key = configurationScopeKey(projectId || null, sessionId);
    if (refresh || !this.snapshot.has(key === "global" ? null : key)) {
      if (projectId === "independent" && sessionId)
        this.configurationSessions.add(sessionId);
      await this.listFresh(projectId, sessionId);
      // A scope can be requested after a concurrent refresh took its roster.
      // Admit it before projecting, never silently use another scope's config.
      if (!this.snapshot.has(key === "global" ? null : key))
        await this.serialize(async () => {
          await this.refresh();
          await this.reconcile(false);
        });
    }
    return this.list(projectId, sessionId);
  }
  private catalogRefresh: Promise<void> | undefined;
  async listFresh(projectId: string, sessionId?: string) {
    // UI invalidations fan out to several readers. Share only work already in
    // flight; a subsequent read still refreshes disk state, not a timed cache.
    // Scope projection and execution-time authorization remain per caller.
    this.catalogRefresh ??= (async () => {
      await this.refreshSkillDirectories();
      await this.serialize(async () => {
        await this.refresh();
        await this.reconcile(false);
      });
    })().finally(() => {
      this.catalogRefresh = undefined;
    });
    await this.catalogRefresh;
    return this.list(projectId, sessionId);
  }
  resolveSkillId(id: string, projectId?: string, sessionId?: string): string {
    if (this.sources.get(id)?.manifest.kind === "skill") return id;
    const matches = [...this.sources].filter(
      ([owner, source]) =>
        source.manifest.kind === "skill" &&
        this.skillVisible(owner, projectId, sessionId) &&
        source.manifest.skills?.some((skill) => skill.invocationId === id),
    );
    if (matches.length !== 1)
      throw new Error(
        "Unknown or ambiguous skill ID; use the current available_skills catalog",
      );
    return matches[0]![0];
  }
  skillAvailable(id: string, context: import("@modera/contracts").ToolContext) {
    return (
      this.runtime.available(id, context.projectId) &&
      this.skillVisible(id, context.projectId, context.sessionId)
    );
  }
  private compositionWarnings(projectId: string) {
    const resolved = this.resolved(projectId);
    return [
      // A layer that failed to load must be visible: otherwise a typo in a
      // configuration file looks exactly like a plugin that was never enabled.
      ...(resolved?.layers ?? [])
        .filter((layer) => layer.error)
        .map((layer) => ({
          level: layer.level,
          severity: "error" as const,
          message: layer.error!,
        })),
      ...(resolved?.warnings ?? []).map((warning) => ({
        ...warning,
        severity: "warning" as const,
      })),
    ];
  }
  translations(projectId: string) {
    return this.runtime.translations
      .list()
      .filter((entry) => this.runtime.available(entry.ownerPluginId, projectId))
      .map((entry) => entry.contribution);
  }
  /** Transient development overrides never enter installed preferences or the grant ledger. */
  deployDevelopment(
    owner: string,
    sources: readonly PluginSource[],
  ): Promise<void> {
    return this.serialize(async () => {
      if (!this.options.development)
        throw new Error("Development bridge is disabled");
      if (
        !sources.length ||
        new Set(sources.map((source) => source.manifest.id)).size !==
          sources.length
      )
        throw new Error("Invalid development batch");
      for (const source of sources) {
        const id = source.manifest.id;
        if (
          this.pendingUninstallRefresh.has(id) ||
          this.uninstallAwaitingRuntimeRemoval(id) ||
          this.prefs.pendingConfigCleanup?.includes(id) ||
          this.prefs.pendingGrantRevocation?.includes(id) ||
          this.prefs.pendingCompositionDisable?.includes(id)
        )
          throw new Error(
            "Finish pending plugin cleanup before connecting development: " +
              id,
          );
        const current = this.development.get(source.manifest.id);
        if (current && current.owner !== owner)
          throw new Error(
            "Plugin is connected to another developer session: " +
              source.manifest.id,
          );
      }
      const before = new Map(this.development);
      const originals = new Map(
        sources.map((source) => [
          source.manifest.id,
          {
            source: this.sources.get(source.manifest.id),
            origin: this.origins.get(source.manifest.id),
          },
        ]),
      );
      try {
        for (const source of [...sources].reverse())
          await this.runtime.remove(source.manifest.id);
        for (const source of sources) {
          const id = source.manifest.id;
          const previous = this.development.get(id);
          this.development.set(id, {
            owner,
            source,
            ...(previous
              ? { original: previous.original, origin: previous.origin }
              : {
                  original: originals.get(id)?.source,
                  origin: originals.get(id)?.origin,
                }),
          });
          this.sources.delete(id);
          this.origins.delete(id);
          this.register(source, "installed");
        }
        await this.refresh();
        await this.reconcile();
        for (const source of sources) {
          const state = this.list(
            this.options.projects?.()[0]?.id ?? "",
          ).plugins.find((item) => item.manifest.id === source.manifest.id);
          const requested = [...this.snapshot.values()].some((scope) =>
            requestedPlugins(scope).has(source.manifest.id),
          );
          if (requested && state?.state !== "active")
            throw new Error(
              `Development activation failed: ${source.manifest.id}: ${state?.error ?? state?.issues?.join("; ") ?? state?.state}`,
            );
        }
        for (const source of sources)
          this.notify({ owner: source.manifest.id, codeChanged: true });
      } catch (cause) {
        for (const source of [...sources].reverse())
          await this.runtime.remove(source.manifest.id);
        this.development.clear();
        for (const [id, record] of before) this.development.set(id, record);
        for (const [id, previous] of originals) {
          this.sources.delete(id);
          this.origins.delete(id);
          if (previous.source)
            this.register(previous.source, previous.origin ?? "installed");
        }
        await this.refresh();
        await this.reconcile();
        throw cause;
      }
    });
  }
  detachDevelopment(owner: string): Promise<void> {
    return this.serialize(async () => {
      const entries = [...this.development].filter(
        ([, entry]) => entry.owner === owner,
      );
      for (const [id] of entries.reverse()) await this.runtime.remove(id);
      for (const [id, entry] of entries) {
        this.development.delete(id);
        this.sources.delete(id);
        this.origins.delete(id);
        if (entry.original)
          this.register(entry.original, entry.origin ?? "installed");
      }
      await this.refresh();
      await this.reconcile();
      for (const [id] of entries) this.notify({ owner: id, codeChanged: true });
    });
  }
  importDirectory(
    directory: string,
    kind: "skill" | "plugin" = "plugin",
    revision?: { id: string; digest: string },
    signal?: AbortSignal,
    skillDirectoryId?: string,
    skillScope?: { projectId: string; workspacePath?: string },
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      const root = await realpath(directory);
      const source = await (kind === "skill"
        ? localSkillSource(root, undefined, skillDirectoryId)
        : localPluginSource(root, revision?.digest));
      const id = source.manifest.id;
      const adopted =
        kind === "skill" ? this.discoveredSkills.get(id) : undefined;
      const adoptedSource = adopted ? this.sources.get(id) : undefined;
      if (this.pendingUninstallRefresh.has(id))
        throw new HostError(
          "INVALID_STATE",
          "plugin-lifecycle",
          "Plugin uninstall refresh must be retried before reinstall",
          false,
        );
      if (
        (this.sources.has(id) && !adoptedSource) ||
        this.prefs.installed.some((item) => item.id === id)
      )
        throw new HostError(
          "INVALID_STATE",
          "plugin-catalog",
          "Plugin already installed: " + id,
          false,
        );
      await this.settleCompositionDisable(id);
      await this.settleGrantRevocation(id);
      await this.settleConfigCleanup(id);
      const next: Preferences = {
        ...this.prefs,
        installed: [
          ...this.prefs.installed,
          {
            id,
            directory: root,
            manifest: JSON.stringify(source.manifest),
            kind,
            ...(skillScope ? { skillScope } : {}),
            ...(revision ? { revision } : {}),
          },
        ],
      };
      if (revision) {
        // Import never inherits stale authorization or starts candidate code.
        await this.grants.revoke(id);
        await this.writeLayer(this.globalCompositionPath, id, false);
      }
      let registered = false;
      let detached = false;
      try {
        if (adoptedSource) {
          await this.runtime.remove(id);
          this.sources.delete(id);
          this.origins.delete(id);
          this.discoveredSkills.delete(id);
          detached = true;
        }
        this.register(source, "installed");
        registered = true;
        await this.refresh();
        await writeJson(this.file, next);
        this.prefs = next;
      } catch (cause) {
        if (registered || detached) {
          const rollbackErrors: unknown[] = [];
          try {
            await this.runtime.remove(id);
          } catch (error) {
            rollbackErrors.push(error);
          }
          this.sources.delete(id);
          this.origins.delete(id);
          if (adoptedSource && adopted) {
            this.register(adoptedSource, "installed");
            this.discoveredSkills.set(id, adopted);
          }
          try {
            await this.refresh();
          } catch (error) {
            rollbackErrors.push(error);
          }
          if (rollbackErrors.length)
            throw new AggregateError(
              [cause, ...rollbackErrors],
              "Plugin import and rollback failed",
            );
        }
        throw cause;
      }
    });
  }
  packageCandidates() {
    return [...this.sources.values()].map((source) => ({
      manifest: source.manifest,
      granted: this.isGranted(source.manifest.id, source),
      digest: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.digest,
      active:
        this.runtime
          .list()
          .find((item) => item.manifest.id === source.manifest.id)?.state ===
        "active",
      bundled: this.origins.get(source.manifest.id) === "bundled",
      repository: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.repository,
    }));
  }
  dependents(id: string) {
    return [...this.sources.values()]
      .filter(
        (source) =>
          source.manifest.id !== id &&
          (source.manifest.dependencies?.some(
            (dep) => dep.id === id && !dep.optional,
          ) ||
            Object.entries(source.manifest.consumes ?? {}).some(
              ([alias, requirement]) =>
                !!requirement.contract &&
                !requirement.optional &&
                this.resolved()?.serviceBindings?.[source.manifest.id]?.[alias]
                  ?.provider === id,
            )),
      )
      .map((source) => ({
        id: source.manifest.id,
        name: source.manifest.name,
      }));
  }
  /** All targets remain stopped until the complete package set is committed. */
  installPackages(
    packages: {
      folder: string;
      record: import("@modera/contracts").PluginPackageRecord & {
        treeDigest: string;
      };
    }[],
    approvals: import("@modera/contracts").PluginManifest[] = [],
    expected?: string,
  ): Promise<void> {
    return this.serialize(async () => {
      if (expected && expected !== JSON.stringify(this.packageCandidates()))
        throw new Error("Installed plugins changed; review a new plan");
      const before = structuredClone(this.prefs);
      const sources = new Map(this.sources);
      const origins = new Map(this.origins);
      const granted = new Set(
        [...sources]
          .filter(([id, source]) => this.grants.isGranted(id, source.manifest))
          .map(([id]) => id),
      );
      const layerPaths = new Set([
        this.globalCompositionPath,
        ...(await Promise.all(
          [...this.configurationSessions].map((sessionId) =>
            this.config.target("independent", sessionId),
          ),
        )),
        ...(await Promise.all(
          (this.options.projects?.() ?? [])
            .filter((item) => item.id !== "independent")
            .map((project) => this.config.target(project.id)),
        )),
      ]);
      const layers = new Map<string, Buffer | undefined>();
      for (const path of layerPaths)
        layers.set(
          path,
          await readFile(path).catch((cause: NodeJS.ErrnoException) => {
            if (cause.code !== "ENOENT") throw cause;
            return undefined;
          }),
        );
      const requested = new Map(
        [...this.snapshot].map(([scope, composition]) => [scope, composition]),
      );
      const affected = new Set(approvals.map((manifest) => manifest.id));
      const future = new Map(
        [...this.sources.values()].map((source) => [
          source.manifest.id,
          source.manifest,
        ]),
      );
      for (const item of packages) {
        const source = await localPluginSource(
          item.folder,
          undefined,
          item.record.treeDigest,
        );
        future.set(source.manifest.id, source.manifest);
        affected.add(source.manifest.id);
      }
      for (const manifest of future.values())
        for (const [alias, requirement] of Object.entries(
          manifest.consumes ?? {},
        )) {
          if (!requirement.contract || requirement.optional) continue;
          const binding =
            this.resolved()?.serviceBindings?.[manifest.id]?.[alias];
          if (
            !affected.has(manifest.id) &&
            (!binding || !affected.has(binding.provider))
          )
            continue;
          if (!binding) continue;
          const provided =
            binding &&
            future.get(binding.provider)?.provides?.[binding.service];
          if (
            !provided ||
            provided.contract !== requirement.contract ||
            provided.apiVersion !== requirement.apiVersion ||
            (provided.transport ?? "clone") !==
              (requirement.transport ?? "clone")
          )
            throw new Error(
              `Required service binding incompatible: ${manifest.id}.${alias}`,
            );
        }
      // Preflight every target before removing any runtime entry.
      for (const item of packages) {
        const source = await localPluginSource(
          item.folder,
          undefined,
          item.record.treeDigest,
        );
        if (
          this.packageCandidates().find(
            (current) => current.manifest.id === source.manifest.id,
          )?.active
        )
          throw new Error("Running package requires a queued installation");
      }
      const changed = new Set<string>();
      try {
        for (const item of packages) {
          const source = await localPluginSource(
            item.folder,
            undefined,
            item.record.treeDigest,
          );
          changed.add(source.manifest.id);
          await this.installPackageNow(item.folder, item.record, true);
        }
        for (const manifest of approvals) {
          const source = this.sources.get(manifest.id);
          if (
            !source ||
            JSON.stringify(source.manifest) !== JSON.stringify(manifest)
          )
            throw new Error(`Approval manifest changed: ${manifest.id}`);
          changed.add(manifest.id);
          await this.grants.grant(manifest.id, manifest);
        }
        for (const id of affected) {
          const source = this.sources.get(id);
          if (!sources.has(id) || !source) continue;
          for (const [scope, composition] of requested) {
            if (!composition.plugins[id]?.enabled) continue;
            const sessionId = scope?.startsWith("session:")
              ? scope.slice(8)
              : undefined;
            await this.enableDependencies(
              source,
              sessionId ? "independent" : scope,
              sessionId,
            );
          }
        }
        await this.refresh();
        await writeJson(this.file, this.prefs);
        this.notify();
      } catch (cause) {
        for (const id of changed) {
          await this.runtime.remove(id);
          this.sources.delete(id);
          this.origins.delete(id);
          await this.grants.revoke(id);
          const source = sources.get(id);
          if (source) {
            this.register(source, origins.get(id) ?? "installed");
            if (granted.has(id)) await this.grants.grant(id, source.manifest);
          }
        }
        await writeJson(this.file, before);
        this.prefs = before;
        for (const [path, bytes] of layers) {
          if (bytes) await writeFile(path, bytes);
          else await rm(path, { force: true });
        }
        await this.refresh();
        throw cause;
      }
    });
  }
  /** Market packages are inert until the ordinary trust/enable flow. Only replace stopped managed packages. */
  installPackage(
    directory: string,
    record: import("@modera/contracts").PluginPackageRecord & {
      treeDigest: string;
    },
  ): Promise<void> {
    return this.serialize(() => this.installPackageNow(directory, record));
  }
  private async installPackageNow(
    directory: string,
    record: import("@modera/contracts").PluginPackageRecord & {
      treeDigest: string;
    },
    batch = false,
  ): Promise<void> {
    const root = await realpath(directory);
    const source = await localPluginSource(root, undefined, record.treeDigest);
    if (record.version !== source.manifest.version)
      throw new Error("Package record version mismatch");
    const id = source.manifest.id;
    if (this.development.has(id))
      throw new Error(
        "Disconnect the development plugin before installing an update",
      );
    if (this.pendingUninstallRefresh.has(id))
      throw new HostError(
        "INVALID_STATE",
        "plugin-lifecycle",
        "Plugin uninstall refresh must be retried before reinstall",
        false,
      );
    if (this.uninstallAwaitingRuntimeRemoval(id))
      throw new HostError(
        "INVALID_STATE",
        "plugin-lifecycle",
        "Plugin uninstall must be retried before reinstall",
        false,
      );
    await this.settleCompositionDisable(id);
    await this.settleGrantRevocation(id);
    await this.settleConfigCleanup(id);
    const previous = this.prefs.installed.find((item) => item.id === id);
    const previousSource = this.sources.get(id);
    const previousGranted = previousSource
      ? this.grants.isGranted(id, previousSource.manifest)
      : false;
    const previousOrigin = this.origins.get(id) ?? "installed";
    const approved =
      !!previousSource &&
      this.isGranted(id, previousSource) &&
      samePluginApproval(previousSource.manifest, source.manifest) &&
      (previous?.package
        ? !!record.repository &&
          previous.package.repository === record.repository
        : previousOrigin === "bundled" &&
          record.repository ===
            `modera-ai/plugin-${id.replace(/^(?:modera|pal)\./, "")}`);
    if (
      previous?.package?.repository &&
      record.source !== "local" &&
      previous.package.repository !== record.repository
    )
      throw new Error("Plugin update repository changed");
    if (previousSource && !previous?.package && previousOrigin !== "bundled")
      throw new Error(
        "This plugin is bundled or a directory import; it cannot be replaced by a market package",
      );
    if (
      this.runtime.list().find((item) => item.manifest.id === id)?.state ===
      "active"
    )
      throw new Error(
        "请先在所有项目中停用此插件，再更新或回退 / Disable the plugin in all scopes before updating",
      );
    if (
      previousSource &&
      (JSON.stringify(source.manifest.config ?? {}) !==
        JSON.stringify(previousSource.manifest.config ?? {}) ||
        source.manifest.configScope !== previousSource.manifest.configScope)
    )
      throw new Error(
        "Plugin configuration changes require a migration; old version retained",
      );
    const next: Preferences = {
      ...this.prefs,
      installed: [
        ...this.prefs.installed.filter((item) => item.id !== id),
        {
          id,
          directory: root,
          manifest: JSON.stringify(source.manifest),
          kind: "plugin",
          package: record,
        },
      ],
    };
    try {
      await this.runtime.remove(id);
      this.sources.delete(id);
      await this.grants.revoke(id);
      if (!previousSource)
        await this.writeLayer(this.globalCompositionPath, id, false);
      this.register(source, "installed");
      if (approved) await this.grants.grant(id, source.manifest);
      if (!batch) await this.refresh();
      if (!batch) await writeJson(this.file, next);
      this.prefs = next;
    } catch (error) {
      if (this.sources.get(id) !== previousSource) {
        await this.runtime.remove(id);
        this.sources.delete(id);
      }
      if (previousSource) {
        if (!this.runtime.list().some((item) => item.manifest.id === id))
          this.register(previousSource, previousOrigin);
        if (previousGranted)
          await this.grants.grant(id, previousSource.manifest);
      }
      if (!batch) await this.refresh();
      throw error;
    }
    this.discoveryErrors.delete(id);
    if (!batch) this.notify();
  }
  /** Replace only a stopped, revision-managed plugin. No uninstall/config deletion. */
  replaceRevision(
    id: string,
    directory: string,
    revision: { id: string; digest: string },
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      const previous = this.prefs.installed.find((record) => record.id === id);
      if (!previous?.revision || this.origins.get(id) !== "installed")
        throw new Error(
          "Only revision-managed installed plugins can be replaced",
        );
      if (
        this.runtime.list().find((item) => item.manifest.id === id)?.state ===
        "active"
      )
        throw new Error(
          "Disable this plugin in all scopes before switching revisions",
        );
      const root = await realpath(directory);
      const source = await localPluginSource(root, revision.digest);
      if (source.manifest.id !== id)
        throw new Error("Revision plugin identity mismatch");
      const previousSource = this.sources.get(id);
      if (!previousSource)
        throw new Error("Installed plugin source unavailable");
      const previousGranted = this.grants.isGranted(
        id,
        previousSource.manifest,
      );
      if (previous.revision.id === revision.id) return;
      // Schema/data migration is a separate capability; preserve existing config shape here.
      if (
        JSON.stringify(source.manifest.config ?? {}) !==
          JSON.stringify(previousSource.manifest.config ?? {}) ||
        source.manifest.configScope !== previousSource.manifest.configScope
      )
        throw new Error("Revision configuration changes require a migration");
      const before = this.prefs;
      const next: Preferences = {
        ...before,
        installed: before.installed.map((record) =>
          record.id === id
            ? {
                id,
                directory: root,
                manifest: JSON.stringify(source.manifest),
                kind: "plugin",
                revision,
              }
            : record,
        ),
      };
      // No candidate execution during replacement. The normal enable flow grants the new manifest.
      await this.grants.revoke(id);
      await this.runtime.remove(id);
      this.sources.delete(id);
      try {
        this.register(source, "installed");
        await this.refresh();
        await writeJson(this.file, next);
        this.prefs = next;
      } catch (error) {
        await this.runtime.remove(id);
        this.sources.delete(id);
        this.register(previousSource, "installed");
        if (previousGranted)
          await this.grants.grant(id, previousSource.manifest);
        await this.refresh();
        throw error;
      }
      this.discoveryErrors.delete(id);
      this.notify();
    });
  }
  private requiredDependencies(source: PluginSource): PluginSource[] {
    const required: PluginSource[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visitDependencies = (current: PluginSource) => {
      if (visiting.has(current.manifest.id))
        throw new Error("Circular dependency: " + current.manifest.id);
      if (visited.has(current.manifest.id)) return;
      visiting.add(current.manifest.id);
      for (const dep of current.manifest.dependencies ?? []) {
        if (dep.optional) continue;
        const target = this.sources.get(dep.id);
        if (!target || target.manifest.version !== dep.version)
          throw new Error(
            `Install compatible dependency first: ${dep.id}@${dep.version}`,
          );
        if (!this.isGranted(dep.id, target))
          throw new Error(
            `Review dependency permissions first: ${dep.id}; use the market installation plan`,
          );
        visitDependencies(target);
        if (!required.some((item) => item.manifest.id === dep.id))
          required.push(target);
      }
      visiting.delete(current.manifest.id);
      visited.add(current.manifest.id);
    };
    visitDependencies(source);
    return required;
  }
  private async enableDependencies(
    source: PluginSource,
    projectId: string | null,
    sessionId?: string,
  ) {
    for (const dependency of this.requiredDependencies(source)) {
      const global =
        projectId === null || dependency.manifest.activationScope === "global";
      await this.writeEnabled(
        dependency.manifest.id,
        global ? null : projectId,
        true,
        sessionId,
      );
    }
  }
  /**
   * The user-facing switch. Enabling records a grant for the exact manifest, so
   * callers must have confirmed it first (see register-plugin-ipc). A
   * composition file never reaches this path, which is what keeps a config file
   * from granting anything.
   */
  setEnabled(
    id: string,
    projectId: string | null,
    enabled: boolean | null,
    expectedRevision?: string,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      if (!this.sources.has(id))
        id = this.resolveSkillId(id, projectId ?? undefined, sessionId);
      if (
        expectedRevision &&
        this.prefs.installed.find((record) => record.id === id)?.revision
          ?.id !== expectedRevision
      )
        throw new Error("Installed revision changed; retry confirmation");
      const source = this.sources.get(id);
      if (!source)
        throw new HostError(
          "NOT_FOUND",
          "plugin-catalog",
          "Plugin not found",
          false,
        );
      if (this.uninstallAwaitingRuntimeRemoval(id))
        throw new HostError(
          "INVALID_STATE",
          "plugin-lifecycle",
          "Plugin uninstall must be retried before enabling",
          false,
        );
      if (projectId !== null && source.manifest.activationScope === "global")
        throw new HostError(
          "INVALID_STATE",
          "plugin-scope",
          "This plugin can only be enabled or disabled globally",
          false,
        );
      const required =
        enabled === true ? this.requiredDependencies(source) : [];
      if (enabled === true) {
        await this.settleCompositionDisable(id);
        await this.settleGrantRevocation(id);
        await this.settleConfigCleanup(id);
      }
      if (required.length)
        await this.enableDependencies(source, projectId, sessionId);
      if (projectId === null) {
        await this.writeEnabled(id, null, enabled);
      } else {
        await this.writeEnabled(
          id,
          projectId,
          enabled,
          sessionId ??
            (projectId === "independent"
              ? this.toolRegistry.currentContext()?.sessionId
              : undefined),
        );
      }
      if (enabled === true) await this.grants.grant(id, source.manifest);
      await this.refresh();
      await this.reconcile();
    });
  }
  private async writeEnabled(
    id: string,
    projectId: string | null,
    enabled: boolean | null,
    sessionId?: string,
  ) {
    const skill =
      this.sources.get(id)?.manifest.kind === "skill"
        ? this.sources.get(id)?.manifest.skills?.[0]
        : undefined;
    if (skill?.invocationId)
      await this.config.setEnabled(
        "skills",
        skill.invocationId,
        enabled,
        projectId,
        sessionId,
        id,
      );
    else {
      await setLayerEnabled(
        await this.config.target(projectId, sessionId),
        this.profile,
        id,
        enabled,
      );
      await this.options.configurationScopeCommitted?.(projectId, sessionId);
    }
  }
  /**
   * Removes a plugin from the composition and forgets everything the user set
   * for it. A plugin shipped with the application keeps its directory; because
   * it is no longer selected, it stays gone across restarts.
   */
  uninstall(id: string): Promise<void> {
    return this.serialize(async () => {
      if (this.development.has(id))
        throw new Error(
          "Disconnect the development plugin before uninstalling",
        );
      if (this.pendingUninstallRefresh.has(id)) {
        await this.finishUninstallWithFeedback(id);
        return;
      }
      if (
        !this.sources.has(id) &&
        !this.prefs.installed.some((item) => item.id === id)
      )
        throw new HostError(
          "NOT_FOUND",
          "plugin-catalog",
          "Plugin not found",
          false,
        );
      // A previous attempt may have committed the uninstall intent while an
      // adapter's in-memory removal failed. Retry that removal without
      // rewriting the intent or changing the original config-retention rule.
      if (this.uninstallAwaitingRuntimeRemoval(id)) {
        await this.finishUninstallWithFeedback(id);
        return;
      }
      const dependents = this.dependents(id);
      if (dependents.length)
        throw new HostError(
          "CONFLICT",
          "plugin-dependency",
          `Cannot uninstall ${id}; required by: ${dependents.map((item) => item.name + " (" + item.id + ")").join(", ")}. Uninstall those plugins first.`,
          false,
        );
      const shipped = this.origins.get(id) === "bundled";
      const directory = this.sources.get(id)?.resourcePath;
      if (
        shipped &&
        (!directory ||
          !this.options.removableDirectories?.includes(basename(directory)))
      )
        throw new HostError(
          "INVALID_STATE",
          "plugin-lifecycle",
          "Core plugins cannot be uninstalled; disable them instead",
          false,
        );
      const packaged = !!this.prefs.installed.find((item) => item.id === id)
        ?.package;
      const next: Preferences = {
        ...this.prefs,
        ...(shipped
          ? {
              removedBundled: [
                ...new Set([...(this.prefs.removedBundled ?? []), id]),
              ],
            }
          : {}),
        installed: this.prefs.installed.filter((item) => item.id !== id),
        pendingCompositionDisable: [
          ...new Set([...(this.prefs.pendingCompositionDisable ?? []), id]),
        ],
        pendingGrantRevocation: [
          ...new Set([...(this.prefs.pendingGrantRevocation ?? []), id]),
        ],
        ...(!packaged && !shipped
          ? {
              pendingConfigCleanup: [
                ...new Set([...(this.prefs.pendingConfigCleanup ?? []), id]),
              ],
            }
          : {}),
      };
      await this.savePreferences(next);
      await this.finishUninstallWithFeedback(id);
    });
  }
  /** Re-register a local directory whose manifest now declares a different ID. */
  reimportChangedId(oldId: string): Promise<string> {
    return this.serialize(async () => {
      const record = this.prefs.installed.find((item) => item.id === oldId);
      if (
        !record ||
        record.kind === "skill" ||
        record.package ||
        this.sources.has(oldId)
      )
        throw new HostError(
          "INVALID_STATE",
          "plugin-catalog",
          "This plugin cannot be re-imported from its existing directory",
          false,
        );
      const source = await localPluginSource(record.directory);
      const newId = source.manifest.id;
      if (newId === oldId)
        throw new HostError(
          "INVALID_STATE",
          "plugin-catalog",
          "Plugin ID has not changed",
          false,
        );
      if (
        this.sources.has(newId) ||
        this.prefs.installed.some((item) => item.id === newId)
      )
        throw new HostError(
          "CONFLICT",
          "plugin-catalog",
          `Plugin already installed: ${newId}`,
          false,
        );
      await this.settleCompositionDisable(newId);
      await this.settleGrantRevocation(newId);
      await this.settleConfigCleanup(newId);
      const next: Preferences = {
        ...this.prefs,
        installed: this.prefs.installed.map((item) =>
          item.id === oldId
            ? { ...item, id: newId, manifest: JSON.stringify(source.manifest) }
            : item,
        ),
        pendingCompositionDisable: [
          ...new Set([...(this.prefs.pendingCompositionDisable ?? []), oldId]),
        ],
        pendingGrantRevocation: [
          ...new Set([...(this.prefs.pendingGrantRevocation ?? []), oldId]),
        ],
        pendingConfigCleanup: [
          ...new Set([...(this.prefs.pendingConfigCleanup ?? []), oldId]),
        ],
      };
      await this.savePreferences(next);
      this.discoveryErrors.delete(oldId);
      this.register(source, "installed");
      await this.settleCompositionDisable(oldId);
      await this.settleGrantRevocation(oldId);
      await this.settleConfigCleanup(oldId);
      await this.refresh();
      await this.reconcile();
      return newId;
    });
  }
  private async finishUninstallWithFeedback(id: string): Promise<void> {
    try {
      await this.finishUninstall(id);
    } catch (cause) {
      console.error("[PluginService] uninstall cleanup incomplete", id, cause);
      throw new HostError(
        "INVALID_STATE",
        "plugin-lifecycle",
        "Plugin uninstall is incomplete. Retry uninstall; if it keeps failing, restart the app.",
        true,
        cause,
      );
    }
  }
  private async finishUninstall(id: string): Promise<void> {
    try {
      if (this.sources.has(id)) await this.runtime.remove(id);
    } catch (cause) {
      // The durable intent already denies the grant. Stop any still-active
      // instance in this process before exposing the retryable failure.
      try {
        await this.reconcile();
      } catch (cleanupError) {
        throw new AggregateError(
          [cause, cleanupError],
          "Plugin removal and deactivation failed",
        );
      }
      throw cause;
    }
    this.sources.delete(id);
    this.origins.delete(id);
    this.discoveredSkills.delete(id);
    const fallback = this.bundledSources.get(id);
    if (fallback && !this.prefs.removedBundled?.includes(id))
      this.register(fallback, "bundled");
    this.discoveryErrors.delete(id);
    this.pendingUninstallRefresh.add(id);
    try {
      await this.settleCompositionDisable(id);
    } catch (cause) {
      console.error(
        "[PluginService] deferred composition disable failed",
        id,
        cause,
      );
    }
    try {
      await this.settleGrantRevocation(id);
    } catch (cause) {
      console.error(
        "[PluginService] deferred grant revocation failed",
        id,
        cause,
      );
    }
    await this.refresh();
    await this.reconcile();
    // Package uninstall preserves configuration and plugin storage for a later reinstall.
    if (this.prefs.pendingConfigCleanup?.includes(id)) {
      try {
        await this.settleConfigCleanup(id);
      } catch (cause) {
        console.error(
          "[PluginService] deferred config cleanup failed",
          id,
          cause,
        );
      }
    }
    if (
      this.prefs.pendingCompositionDisable?.includes(id) ||
      this.prefs.pendingGrantRevocation?.includes(id) ||
      this.prefs.pendingConfigCleanup?.includes(id)
    )
      throw new Error("Plugin uninstall cleanup remains pending");
    this.pendingUninstallRefresh.delete(id);
  }
  close(): Promise<void> {
    return this.serialize(async () => {
      this.fileCommands?.dispose();
      await this.runtime.close();
    });
  }
  forgetProject(projectId: string): Promise<void> {
    return this.serialize(async () => {
      await this.config.forget({ projectId });
      await this.refresh();
      await this.reconcile();
    });
  }
  private skillVisible(
    id: string,
    projectId?: string,
    sessionId = this.toolRegistry.currentContext()?.sessionId,
  ): boolean {
    if (!this.managedSkillVisible(id, projectId, sessionId)) return false;
    const discovered = this.discoveredSkills.get(id);
    if (
      discovered &&
      !discovered.scopes.has(null) &&
      !discovered.scopes.has(projectId ?? null)
    )
      return false;
    if (
      sessionId &&
      discovered?.sessions &&
      !discovered.sessions.has(sessionId)
    )
      return false;
    const source = this.sources.get(id);
    if (source?.manifest.kind === "skill") {
      const scoped = this.resolved(projectId);
      const sources = [...this.sources];
      const priorityOf = (owner: string, index: number) => {
        const item = this.discoveredSkills.get(owner);
        if (item)
          return projectId && item.scopes.has(projectId)
            ? 100_000 + item.scopes.get(projectId)!
            : (item.scopes.get(null) ?? -2);
        if (this.origins.get(owner) === "bundled") return -1;
        // Explicit imports form a managed user/project overlay. Later imports win.
        return (
          (scoped?.plugins[owner]?.enabledSource === "project"
            ? 200_000
            : 50_000) + index
        );
      };
      const priority = priorityOf(
        id,
        sources.findIndex(([owner]) => owner === id),
      );
      for (const [index, [otherId, otherSource]] of sources.entries()) {
        if (otherSource.manifest.kind !== "skill") continue;
        if (!this.managedSkillVisible(otherId, projectId, sessionId)) continue;
        const item = this.discoveredSkills.get(otherId);
        if (
          item &&
          !item.scopes.has(null) &&
          !item.scopes.has(projectId ?? null)
        )
          continue;
        if (item?.sessions && (!sessionId || !item.sessions.has(sessionId)))
          continue;
        const otherPriority = priorityOf(otherId, index);
        // A disabled project override must not silently reactivate a global copy.
        if (
          otherPriority > priority &&
          (this.sources.get(otherId)?.manifest.skills?.[0]?.invocationId ??
            otherId) === (source.manifest.skills?.[0]?.invocationId ?? id)
        )
          return false;
      }
    }
    return true;
  }
  private managedSkillVisible(
    id: string,
    projectId?: string,
    sessionId?: string,
  ) {
    const scope = this.prefs.installed.find(
      (item) => item.id === id,
    )?.skillScope;
    if (!scope) return true;
    if (scope.projectId !== projectId) return false;
    return (
      !scope.workspacePath ||
      (!!sessionId &&
        resolve(
          this.configurationWorkspaces.get(sessionId) ?? "",
        ).toLowerCase() === resolve(scope.workspacePath).toLowerCase())
    );
  }
  private enabled(id: string, projectId?: string): boolean {
    const manifest = this.sources.get(id)?.manifest;
    const workspace =
      this.toolRegistry.currentContext()?.workspacePath ??
      (projectId ? this.projectPath(projectId) : undefined);
    if (
      workspace?.startsWith("ssh://") &&
      manifest &&
      manifest.permissions.some((permission) =>
        ["workspace.read", "workspace.write", "process.spawn"].includes(
          permission,
        ),
      ) &&
      !manifest.workspaceTargets?.includes("ssh")
    )
      return false;
    const current = this.toolRegistry.currentContext();
    if (!this.managedSkillVisible(id, projectId, current?.sessionId))
      return false;
    const discovered = this.discoveredSkills.get(id);
    if (
      discovered &&
      !discovered.scopes.has(null) &&
      !discovered.scopes.has(projectId ?? null)
    )
      return false;
    const context = this.toolRegistry.currentContext();
    const entry =
      projectId === "independent" &&
      !(context?.projectId === projectId && context.sessionId)
        ? ([...this.snapshot]
            .filter(([key]) => key?.startsWith("session:"))
            .map(([, scope]) => scope.plugins[id])
            .find((item) => item?.enabled && !item.issues.length) ??
          this.resolved(projectId)?.plugins[id])
        : this.resolved(projectId)?.plugins[id];
    if (!entry || entry.issues.length) return false;
    if (!entry.enabled) return false;
    const source = this.sources.get(id);
    return source ? this.isGranted(id, source) : false;
  }
  private async reconcile(notify = true): Promise<void> {
    const wanted = new Set<string>();
    for (const [, resolved] of this.snapshot)
      for (const id of requestedPlugins(resolved))
        if (this.sources.has(id) && this.isGranted(id, this.sources.get(id)!))
          wanted.add(id);
    await this.runtime.reconcile(
      wanted,
      this.resolved()?.serviceBindings ?? {},
    );
    await this.configurationReady?.();
    await this.cleanupProcessor?.();
    if (notify) this.notify();
  }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
