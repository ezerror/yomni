import { createScopedReadCache } from "@yomni/plugin-sdk";
import { diagnosticError, uiDescriptorSlotId, UI_DESCRIPTOR_KIND, type PluginUiDescriptor } from "@yomni/contracts";
import { profileStartup } from "../infrastructure/startup-profile";
import { registerAttachmentCapabilities } from "./commands/attachment-capabilities";
import { ProviderDelegationService } from "./providers/provider-delegation-service";
import { registerBrowserNavigation } from "./navigation/browser-navigation-service";
import { DefaultProviderStore } from "./providers/default-provider-store";
import { registerFileNavigation } from "./navigation/file-navigation-service";
import {
  PublicCapabilityService,
  type PublicSource,
} from "../public-capabilities/public-capability-service";
import { createPublicCapabilities } from "@yomni/plugin-sdk/public-capabilities";
import {
  PUBLIC_COMMAND_DEFINITIONS,
  isPublicCommand,
  publicCommandId,
  publicCommandOperation,
} from "@yomni/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { BrowserWindow, dialog, shell } from "electron";
import { findNativeWindow } from "../platform/native-window-context";
import { writeClipboardText } from "../platform/clipboard";
import { registerClipboardCommands } from "./clipboard/clipboard-command-service";
import { localData } from "./local-data";
import { isDeepStrictEqual } from "node:util";
import { desktopWindowsExtension } from "./desktop-windows-extension";
import {
  mkdir,
  readFile,
  realpath,
  writeFile,
  rename,
  rm,
  lstat,
} from "@yomni/plugin-sdk/workspace-fs";
import {
  dirname,
  join,
  basename,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import { randomUUID } from "node:crypto";
import { installationBoundary } from "./packages/installation-boundary";
import {
  samePluginApproval,
  localizeMetadata,
  type PluginStatus,
} from "@yomni/contracts";
import {
  cancellable,
  requestedPlugins,
  startupPlugins,
  resolvePluginDependencyPlan,
  dependencyImpact,
  resolveComposition,
  dumpComposition,
  resolveBundleMembers,
  planBundleSelection,
  type CompositionLayer,
  type PluginSource,
  type ResolvedComposition,
} from "@yomni/plugin-host";
import { PluginRuntime } from "@yomni/plugin-host";
import type { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { HostError } from "../infrastructure/host-error";
import { localPluginSource } from "./local-plugin-source";
import { scanPluginDirectories } from "./plugin-directory";
import type { ShippedPluginLocation } from "./product-plugin-root";
import {
  PluginConfigStore,
  configurationScopeKey,
} from "./plugin-config-store";
import { GrantLedger, manifestFingerprint } from "./grant-ledger";
import { FileCommandService } from "./files/file-command-service";
import { ProcessCommandService } from "../processes/process-command-service";
import { PtyRetention } from "../processes/pty-retention";
import { backendCommandClient } from "@yomni/plugin-host";
import {
  COMPOSITION_FILE,
  setLayerEnabled,
  loadCompositionLayers,
} from "./composition-store";
import {
  isWorkspaceDisconnected,
  withOptionalRemoteOperations,
} from "../infrastructure/optional-remote-operations";

interface ImportRecord {
  package?: import("@yomni/contracts").PluginPackageRecord;
  id: string;
  directory: string;
  manifest: string;
  kind?: "plugin";
  revision?: { id: string; digest: string };
}

/** Installed package registry; enablement belongs exclusively to composition layers. */
interface Preferences {
  bundleSelections?: import("@yomni/plugin-host").BundleSelections;
  removedBundled?: string[];
  pendingConfigCleanup?: string[];
  pendingDataCleanup?: string[];
  pendingGrantRevocation?: string[];
  pendingCompositionDisable?: string[];
  installed: ImportRecord[];
}

export interface PluginServiceOptions {
  readonly diagnostics?: import("../infrastructure/diagnostic-log").DiagnosticLog;
  /** Electron-owned credentials and persistent browser data for this owner. */
  readonly clearLocalData?: (owner: string) => Promise<void>;
  readonly profileRoot?: string;
  readonly terminalAccount?: () => import("@yomni/contracts/plugin").ServiceHandle | undefined;
  readonly directoryGrants?: import("../platform/directory-grants-source").DirectoryGrantRegistry;
  readonly conversationFolderRoots?: (context: import("@yomni/contracts").ToolContext) => Promise<readonly string[]>;
  /** Product-owned features use the same manifest and runtime as installed plugins. */
  readonly embeddedSources?: readonly PluginSource[];
  readonly importChatFile?: (
    path: string,
  ) => Promise<import("@yomni/contracts").Attachment>;
  readonly configurationWorkspace?: (
    projectId: string | undefined,
    sessionId?: string,
  ) => Promise<string | undefined>;
  readonly workspaceFileNavigation?: (
    path: string,
    context: import("@yomni/contracts").ToolContext,
  ) => Promise<
    | import("./navigation/workspace-file-navigation").WorkspaceFileTarget
    | undefined
  >;
  readonly configurationScopeCommitted?: (
    projectId: string | null,
    sessionId?: string,
  ) => Promise<void>;
  readonly development?: boolean;
  readonly removableDirectories?: readonly string[];
  /** Exact packaged sources from the selected product lock. */
  readonly shippedPluginDirectories?: ReadonlyMap<
    string,
    ShippedPluginLocation
  >;
  /** Directory scan roots for development and explicitly selected sources. */
  readonly pluginDirectories?: readonly string[];
  /** Shipped default composition. The product always supplies one. */
  readonly defaultComposition?: string;
  /** Optional bundled plugin configuration defaults for development. */
  readonly developmentDefaults?: string;
  /** The user's own layer. Defaults next to the preferences file. */
  readonly globalComposition?: string;
  /** Highest-precedence layer, for development and tests. */
  readonly overlayComposition?: string;
  readonly grantsFile?: string;
  readonly profile?: string;
  /** Exact app-shipped sources that are part of the trusted core, never directory imports. */
  readonly trustedBundled?: Readonly<Record<string, string>>;
}

export class PluginService {
  contributionSource(id: string) {
    const source = this.sources.get(id);
    return source
      ? { manifest: source.manifest, granted: this.isGranted(id, source) }
      : undefined;
  }
  /** Host contribution domains share the plugin's actual activation and scope checks. */
  contributionAvailable(
    id: string,
    scope: import("@yomni/contracts").ConfigurationScope,
  ) {
    return this.operations.run(
      {
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
        sessionId: scope.sessionId ?? "settings",
        runId: "settings",
        signal: new AbortController().signal,
      },
      () => this.runtime.available(id),
    );
  }
  private fileCommands?: FileCommandService;
  private readonly hostCommandDisposers: (() => void)[] = [];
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
  private retainedTerminals?: PtyRetention;
  initializeRetainedTerminals() {
    return this.retainedTerminals?.initialize();
  }
  prepareTerminalShutdown() {
    this.processCommands?.prepareForQuit();
  }
  releaseTerminalsForRelocation() {
    return this.retainedTerminals?.releaseProfile();
  }
  processResourceInventory() {
    return this.processCommands?.resourceInventory() ?? [];
  }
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
      !source.manifest.permissions.includes(
        write ? "yomni.fs.write" : "yomni.fs.read",
      )
    )
      throw new Error("Plugin file permission unavailable");
    await this.fileCommands!.add(owner, projectId, path, write);
  }
  async fileAccessRemove(owner: string, id: string) {
    await this.fileCommands!.remove(owner, id);
  }
  configurationReady?: () => Promise<void>;
  desktopWindows?: import("../desktop-windows/desktop-window-service").DesktopWindowService;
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
  // Startup replays prepared packages before the first runtime activation.
  private activationReady = false;
  listOpeners(projectId?: string) {
    return this.runtime.openers.list(projectId);
  }
  openProjectWith(id: string, directory: string, projectId?: string) {
    return this.runtime.openers.open(id, directory, projectId);
  }
  webPages:
    | ((
        owner: string,
        command: import("@yomni/contracts").WebPageCommand,
        context: import("@yomni/contracts").ToolContext,
        ownerSignal: AbortSignal,
      ) => Promise<unknown>)
    | undefined;
  sandboxDocuments:
    | ((
        owner: string,
        input: import("@yomni/contracts").SandboxPreviewInput,
        context: import("@yomni/contracts").ToolContext,
      ) => Promise<import("@yomni/contracts").SandboxPreviewResult>)
    | undefined;
  panels:
    | ((
        owner: string,
        id: string,
        resource: string | undefined,
        context: import("@yomni/contracts").ToolContext,
        close?: boolean,
        options?: import("@yomni/contracts").PluginPanelOpenOptions,
      ) => Promise<void>)
    | undefined;
  revealPanel:
    | ((
        owner: string,
        id: string,
        resource: string | undefined,
        context: import("@yomni/contracts").ToolContext,
        target: import("@yomni/contracts").PluginPanelRevealTarget,
        task?: import("../plugin-surfaces/surface-service").ScheduledPanelOrigin,
      ) => Promise<void>)
    | undefined;
  readonly config: PluginConfigStore;
  async updateConfig(input: import("@yomni/contracts").PluginConfigUpdate) {
    await this.config.update(input);
    await this.refresh();
    this.notify({ owner: input.id });
  }
  private sources = new Map<string, PluginSource>();
  private readonly rendererAssets = createScopedReadCache<Awaited<ReturnType<NonNullable<PluginSource["readFrontend"]>>>>({
    maxEntries: 32, maxBytes: 12 * 1024 * 1024, ttlMs: 120_000,
    size: asset => asset.mime === "text/javascript" ? asset.body.byteLength : -1,
  });
  private readonly rendererGenerations = new WeakMap<object, number>();
  private nextRendererGeneration = 0;
  private rendererGeneration(key: object) {
    let value = this.rendererGenerations.get(key);
    if (!value) this.rendererGenerations.set(key, value = ++this.nextRendererGeneration);
    return value;
  }
  private rendererReads?: WeakMap<AbortSignal, Map<string, {
    source: PluginSource;
    pending: ReturnType<NonNullable<PluginSource["readFrontend"]>>;
  }>>;
  /** Where each plugin came from. Presentation only: it grants nothing. */
  private origins = new Map<string, "bundled" | "installed">();
  serviceHandle(owner: string, alias: string, projectId?: string) {
    return this.runtime.serviceHandle(owner, alias, projectId);
  }
  serviceConnections(owner: string, projectId?: string) {
    return this.runtime.serviceConnections(owner, projectId, (id) => {
      const source = this.sources.get(id);
      return !!source && this.isGranted(id, source);
    });
  }
  private boundServiceHandle(
    owner: string,
    alias: string,
    scope?: import("@yomni/contracts").ServiceCallScope,
  ) {
    scope?.signal?.throwIfAborted();
    try {
      return this.runtime.serviceHandle(owner, alias, scope?.projectId);
    } catch (error) {
      const readBinding = () =>
        this.runtime
          .serviceConnections(owner, undefined, undefined, alias)
          .find((item) => !item.selection);
      const connection = readBinding();
      if (connection?.state !== "provider-deferred" || !connection.binding)
        throw error;
      const lifetime = this.runtime.lifetime(owner).signal;
      const binding = connection.binding;
      const signal = scope?.signal
        ? AbortSignal.any([lifetime, scope.signal])
        : lifetime;
      return cancellable(this.demand(binding.provider), signal).then(() => {
        lifetime.throwIfAborted();
        scope?.signal?.throwIfAborted();
        const current = readBinding();
        if (
          current?.binding?.provider !== binding.provider ||
          current.binding.service !== binding.service
        )
          throw new Error("Service binding changed during activation");
        return this.runtime.serviceHandle(owner, alias, scope?.projectId);
      });
    }
  }
  /** Native adapters enter through the current declared connection after a rebind. */
  admitNativeServiceHandle(owner: string, alias: string, signal?: AbortSignal) {
    const resolve = () =>
      this.boundServiceHandle(owner, alias, signal ? { signal } : undefined);
    try {
      return resolve();
    } catch (error) {
      if (
        this.runtime.available(owner) ||
        this.compositionTransaction.getStore()?.active
      )
        throw error;
      return this.admitNativeService(owner, signal).then(resolve);
    }
  }
  private async admitNativeService(owner: string, signal?: AbortSignal) {
    await (signal ? cancellable(this.queue, signal) : this.queue);
    signal?.throwIfAborted();
    if (!this.runtime.available(owner) && this.runtime.canDemand(owner)) {
      const activating = this.demand(owner);
      await (signal ? cancellable(activating, signal) : activating);
    }
  }
  selectService(
    owner: string,
    alias: string,
    binding: import("@yomni/contracts").ServiceBinding,
    scope?: import("@yomni/contracts").ServiceCallScope,
  ) {
    return this.runtime.selectService(owner, alias, binding, scope);
  }
  private readonly presentationStarts = new WeakMap<
    AbortSignal,
    Promise<void>
  >();
  /** Frontend transports carry data only; backend reference capabilities stay in their realm. */
  async frontendServiceHandle(
    owner: string,
    alias: string,
    scope?: import("@yomni/contracts").ServiceCallScope,
    binding?: import("@yomni/contracts").ServiceBinding,
  ) {
    const source = this.sources.get(owner);
    const requirement = source?.manifest.consumes?.[alias];
    if (!requirement || requirement.transport === "reference")
      throw new Error("Frontend service must be a declared data service");
    if (source.manifest.declarativeUi && !this.runtime.available(owner)) {
      const presentation = this.runtime.presentationSignal(owner);
      const signal = scope?.signal
        ? AbortSignal.any([presentation, scope.signal])
        : presentation;
      signal.throwIfAborted();
      let starting = this.presentationStarts.get(presentation);
      if (!starting) {
        starting = this.demand(owner).finally(() =>
          this.presentationStarts.delete(presentation),
        );
        this.presentationStarts.set(presentation, starting);
      }
      await cancellable(starting, signal);
      signal.throwIfAborted();
      if (source !== this.sources.get(owner))
        throw new Error("Frontend service source changed during activation");
    }
    return binding
      ? this.runtime.selectService(owner, alias, binding, scope)
      : this.boundServiceHandle(owner, alias, scope);
  }
  async demand(owner: string): Promise<void> {
    const active = this.runtime.available(owner);
    await this.runtime.demand(owner);
    if (!active) this.notify({ owner });
  }
  /** Execution lifetime for a declared service caller, independent of an RPC lease. */
  resourceSignal(
    owner: string,
    context: Partial<import("@yomni/contracts").ToolContext> = {},
  ) {
    return this.runtime.lifetime(owner).signal;
  }
  /** Domain providers consume declared data slots through the same admission rules as UI mounts. */
  dataSlot(
    owner: string,
    slot: string,
    context: import("@yomni/contracts").ToolContext,
  ) {
    return this.runtime.slots
      .resolve(
        owner,
        slot,
        { projectId: context.projectId },
        context.projectId ?? "",
      )
      .matches.map((match) => ({
        id: match.contribution.id,
        owner: match.owner,
        content: match.contribution.content,
      }));
  }
  async invokeDataSlot(
    owner: string,
    slot: string,
    source: string,
    operation: string,
    input: unknown,
    context: import("@yomni/contracts").ToolContext,
  ) {
    const match = this.runtime.slots
      .resolve(
        owner,
        slot,
        { projectId: context.projectId },
        context.projectId ?? "",
      )
      .matches.find((entry) => entry.contribution.id === source);
    const command = match?.contribution.content[operation];
    if (
      !match ||
      typeof command !== "string" ||
      !match.contribution.commands?.includes(command)
    )
      throw new Error("Extension operation unavailable");
    return this.operations.run(context, () =>
      this.runtime.commands.executeBound(
        match.owner,
        command,
        input,
        context,
        {
          id: slot,
          ...(context.projectId ? { projectId: context.projectId } : {}),
          sessionId: context.sessionId,
          locale: "zh-CN",
        },
        match.contribution.commands!,
      ),
    );
  }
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
        : this.runtime.available(owner) || this.runtime.canDemand(owner)) ||
      !definition ||
      !source?.readFrontend
    )
      throw new Error("Frontend unavailable");
    return {
      entry: definition.entry,
      // Bind the view type to the same source as the admitted assets. Opening a
      // surface does not require materializing the plugin management catalog.
      ...(source.manifest.lightweight ? { lightweight: true } : {}),
      ...(Object.keys(source.manifest.frontends ?? {}).length > 1
        ? { scopeKey: name }
        : {}),
      route: async (
        path: string,
        method: "GET" | "POST",
        input: unknown,
        signal: AbortSignal,
      ) => {
        await this.demand(owner);
        const route = source.manifest.httpRoutes?.find(
          (item) =>
            item.frontend === name &&
            item.path === path &&
            item.method === method,
        );
        if (!route) throw new Error("Plugin route unavailable");
        return this.runtime
          .serviceHandle(owner, route.service, projectId || undefined)
          .call(route.operation, input, {
            ...(projectId ? { projectId } : {}),
            signal,
          });
      },
      read: async (path: string) => {
        if (!settings) await this.demand(owner);
        if (
          !(settings
            ? this.sources.get(owner)?.manifest.settings?.frontend === name
            : this.runtime.available(owner))
        )
          throw new Error("Frontend disabled");
        return source.readFrontend!(name, path);
      },
    };
  }
  /** Native windows select ordinary UI slot contributions; no business plugin is privileged. */
  windowFrontend(
    slot: string,
  ): import("../platform/plugin-window-host").WindowFrontend | undefined {
    const owner = this.runtime.slots.owner(slot);
    if (!owner || !this.runtime.available(owner)) return undefined;
    const resolved = this.runtime.slots.resolve(owner, slot, {}, "");
    if (!resolved.matches.length) return undefined;
    if (resolved.matches.length > 1)
      throw new Error("A native window slot requires one selected frontend");
    const match = resolved.matches[0]!;
    const name = match.contribution.content.frontend;
    if (typeof name !== "string")
      throw new Error("Window frontend declaration missing");
    const frontend = this.frontend(match.owner, "", name);
    return {
      owner: match.owner,
      frontend: name,
      entry: frontend.entry,
      signal: this.runtime.lifetime(match.owner).signal,
      read: frontend.read,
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
      !this.runtime.available(owner) ||
      !source.manifest.permissions.includes("yomni.host.inject")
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
    (event: import("@yomni/contracts").PluginUiChange) => void
  >();
  settingsList(
    projectId: string | null,
    sessionId?: string,
  ): ReturnType<PluginService["settingsListInContext"]> {
    if (projectId && sessionId)
      return this.operations.run(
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
      (this.runtime.available(source.manifest.id) ||
        this.runtime.canDemand(source.manifest.id))
        ? [
            {
              ...source.manifest.settings,
              id: source.manifest.id,
              ...(source.manifest.icon ? { icon: source.manifest.icon } : {}),
              enabled: this.runtime.available(source.manifest.id),
            },
          ]
        : [],
    );
  }
  async settingsCommand(
    id: string,
    projectId: string | null,
    command: string,
    input: unknown,
    source: { signal: AbortSignal; locale: string },
  ) {
    source.signal.throwIfAborted();
    await this.demand(id);
    source.signal.throwIfAborted();
    return this.runtime.settingsCommand(id, projectId, command, input, source);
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
        config: this.config.read(id),
        fields: source.manifest.config ?? {},
        ...(source.manifest.permissions.includes("yomni.prompts.read")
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
        enabled: this.runtime.available(id),
      },
    };
  }
  onUiChanged(
    listener: (event: import("@yomni/contracts").PluginUiChange) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private notify(event: import("@yomni/contracts").PluginUiChange = {}): void {
    for (const listener of this.listeners) listener(event);
  }
  uiList(projectId: string, sessionId?: string, descriptorId?: string) {
    if (sessionId)
      return this.operations.run(
        {
          projectId,
          sessionId,
          runId: "ui",
          signal: new AbortController().signal,
        },
        () => this.runtime.ui.list(projectId, descriptorId),
      );
    return this.runtime.ui.list(projectId, descriptorId);
  }
  presentationCatalog(projectId?: string): import("@yomni/contracts/plugin-catalog").PluginPresentationSnapshot {
    const directory = this.slotCatalog(UI_DESCRIPTOR_KIND, projectId);
    return {
      plugins: this.runtime.presentationPlugins(),
      emptyUiSlots: this.runtime.slots.emptyUiSlots(projectId),
      ui: directory.contributions.map(({ owner, content }) => ({
        ...(content.descriptor as unknown as PluginUiDescriptor),
        owner,
      })),
    };
  }
  slotCatalog(
    target: { id: string; version: number } | { slot: string; version: number },
    projectId?: string,
  ) {
    return "slot" in target
      ? this.runtime.slots.catalogSlot(target.slot, target.version, projectId)
      : this.runtime.slots.catalog(target, projectId);
  }
  developmentCatalog(
    projectId = "",
  ): import("@yomni/contracts/plugin-catalog").PluginDevelopmentCatalog {
    return {
      services: this.runtime.services.describe(projectId),
      slots: this.runtime.slots.describe(),
      kinds: this.runtime.slots.kinds.describe(),
      permissions: this.runtime.permissions.describe(),
      commands: this.runtime.commands.describe(projectId),
      plugins: this.list(projectId).plugins.map(
        ({ manifest, enabled, state }) => ({
          id: manifest.id,
          enabled,
          state,
          provides: manifest.provides ?? {},
          declarations: manifest.declarations ?? {},
        }),
      ),
    };
  }
  providerCatalog(context: import("@yomni/plugin-host").ProviderCatalogScope) {
    return this.runtime.providers.catalog(context);
  }
  selectProvider(
    id: string,
    version: number,
    provider: string | undefined,
    context: import("@yomni/plugin-host").ProviderCatalogScope,
  ) {
    return this.runtime.providers.select(id, version, provider, context);
  }
  providerAvailable(
    owner: string,
    id: string,
    version: number,
    context: import("@yomni/contracts").ToolContext,
    request: import("@yomni/contracts").PluginUiRequest,
    allowed: readonly import("@yomni/contracts").PluginCapabilityReference[],
    budget?: readonly import("@yomni/contracts").PluginPermission[],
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
    context: import("@yomni/contracts").ToolContext,
    request: import("@yomni/contracts").PluginUiRequest,
    allowed: readonly import("@yomni/contracts").PluginCapabilityReference[],
    budget?: readonly import("@yomni/contracts").PluginPermission[],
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
    context: import("@yomni/contracts").ToolContext,
    request: import("@yomni/contracts").PluginUiRequest,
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
    context: import("@yomni/contracts").ToolContext,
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
      return this.operations.run(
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
  invokeMenu(
    id: string,
    context: import("@yomni/contracts").ToolContext,
    locale = "en",
  ) {
    return this.operations.run(context, () =>
      this.runtime.commands.execute(id, context.projectId, context.sessionId, {
        signal: context.signal,
        locale,
      }),
    );
  }
  commandExecute(id: string, projectId: string, sessionId: string) {
    return this.operations.run(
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
        ?.manifest.permissions.includes("yomni.runs.schedule") &&
      this.runtime.available(owner)
    );
  }
  canReadHistory(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.includes("yomni.history.read") &&
      this.runtime.available(owner)
    );
  }
  canReadWorkspace(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.includes("yomni.fs.read") &&
      this.runtime.available(owner)
    );
  }
  canDelegate(owner: string, projectId: string): boolean {
    return (
      !!this.sources
        .get(owner)
        ?.manifest.permissions.includes("yomni.runs.delegate") &&
      this.runtime.available(owner)
    );
  }
  bindTerminal(
    request: import("@yomni/contracts").PluginUiRequest,
    context: import("@yomni/contracts").ToolContext,
  ) {
    return this.runtime.ui.bindTerminal(request, context);
  }
  async uiCommand(
    request: import("@yomni/contracts").PluginUiRequest,
    context: import("@yomni/contracts").ToolContext,
    id: string,
    input: unknown,
  ) {
    return this.operations.run(context, async () => {
      const changesState = this.runtime.ui.commandChangesState(request.id, id);
      try {
        return await this.runtime.ui.command(request, context, id, input);
      } finally {
        if (changesState) {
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
  async uiRequest(
    request: import("@yomni/contracts").PluginUiRequest,
    context: import("@yomni/contracts").ToolContext,
  ) {
    return this.operations.run(context, async () => {
      try {
        return await this.runtime.ui.request(request, context);
      } catch (error) {
        // Preserve the cause chain here, before Electron reduces errors to text.
        if (this.options.diagnostics && (!context.signal.aborted || context.signal.reason?.name === "TimeoutError")) {
          try {
            const owner = this.runtime.ui
              .list(context.projectId ?? "")
              .find((item) => item.id === request.id)?.owner;
            void this.options.diagnostics.record(owner ?? "desktop", {
              operation: request.action ? "ui.action" : "ui.render",
              level: "error",
              ...diagnosticError(error),
            }, context.sessionId);
          } catch {
            // A disappearing provider must not mask the original failure.
          }
        }
        throw error;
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
  uiUnmount(
    request: import("@yomni/contracts").PluginUiRequest,
    context: import("@yomni/contracts").ToolContext,
  ) {
    const mounted = this.runtime.ui.mountedContext(request);
    if (!mounted) return Promise.resolve();
    return this.operations.run(mounted, () => this.runtime.ui.unmount(request));
  }
  async toolSlotCall(
    sourceKey: string,
    input: import("@yomni/contracts").PluginSlotRequest,
    context: import("@yomni/contracts").ToolContext,
    request: import("@yomni/contracts").PluginUiRequest,
    readOnly: boolean,
    provider?: string,
  ) {
    if (!this.toolsClient) throw new Error("Tool catalog unavailable");
    let toolOwner = provider;
    // Hydrated live/history provenance already identifies an active provider.
    // Keep discovery for dormant providers: settings may admit their directory
    // before the first historical presentation can resolve its contribution.
    if (!provider || !this.runtime.available(provider)) {
      const catalog = await this.toolsClient.settings({
        scope: {
          ...(context.projectId ? { projectId: context.projectId } : {}),
          sessionId: context.sessionId,
        },
      });
      toolOwner ??=
        catalog.tools.find((item) => item.definition.id === request.tool?.name)
          ?.owner ??
        [...this.sources.values()].find((source) =>
          source.manifest.tools?.some((item) => item.id === request.tool?.name),
        )?.manifest.id;
    }
    // Presentation is selected independently of execution. Executor-owned tools
    // have no plugin renderer; declared or recorded providers must remain live.
    if (
      toolOwner &&
      !this.runtime.available(toolOwner) &&
      !this.runtime.canDemand(toolOwner)
    )
      throw new Error("Tool provider unavailable");
    const owner = this.runtime.slots.owner(request.id);
    if (!owner || !this.runtime.available(owner))
      throw new Error("Tool presentation provider unavailable");
    return this.operations.run(context, () =>
      this.runtime.slotInstances.call(
        {
          key: sourceKey,
          owner,
          context,
          request,
          readOnly,
          accept: (match) =>
            match.owner === toolOwner &&
            Array.isArray(match.contribution.content.toolNames) &&
            match.contribution.content.toolNames.includes(request.tool!.name),
        },
        input,
        (owner, module) =>
          this.hostRenderer(owner, context.projectId ?? "", module),
        (owner, alias, scope, binding) =>
          this.frontendServiceHandle(owner, alias, scope, binding),
      ),
    );
  }
  slotOwner(slot: string): string | undefined {
    return this.runtime.slots.owner(slot);
  }
  slotCall(
    sourceKey: string,
    owner: string,
    input: import("@yomni/contracts").PluginSlotRequest,
    context: import("@yomni/contracts").ToolContext,
    request: import("@yomni/contracts").PluginUiRequest,
    policy: { readonly readOnly?: boolean } = {},
  ) {
    return this.operations.run(context, () =>
      this.runtime.slotInstances.call(
        { key: sourceKey, owner, context, request, ...policy },
        input,
        (contributor, module) =>
          this.hostRenderer(contributor, context.projectId ?? "", module),
        (contributor, alias, scope, binding) =>
          this.frontendServiceHandle(contributor, alias, scope, binding),
      ),
    );
  }
  private prefs: Preferences = { installed: [] };
  private dependentCatalog:
    | ReadonlyMap<string, readonly { id: string; name: string }[]>
    | undefined;
  private readonly runtime: PluginRuntime;
  private readonly operations = new AsyncLocalStorage<
    import("@yomni/contracts").ToolContext
  >();
  toolsClient?: AgentToolsClient;
  readonly publicCapabilities: PublicCapabilityService;
  private readonly publicCommandSources = new AsyncLocalStorage<PublicSource>();
  commandLocale(
    context: import("@yomni/contracts").ToolContext,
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
    context: import("@yomni/contracts").ToolContext,
    request: import("@yomni/contracts").PluginUiRequest,
    window: BrowserWindow | undefined,
    viewId?: string,
    allowed?: readonly string[],
  ): PublicSource {
    const commandAuthority = this.runtime.commands.authority(context);
    request = commandAuthority?.request ?? request;
    context = Object.freeze({ ...context });
    request = structuredClone(request);
    const manifest = this.sources.get(owner)?.manifest;
    const taskSignal = this.operations.run(context, () =>
      this.resourceSignal(owner, context),
    );
    return {
      id: viewId ?? `${owner}:${context.projectId ?? ""}:${context.sessionId}`,
      owner,
      label: manifest?.name ?? owner,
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
        !!manifest?.declarations?.consumes?.commands?.some(
          (c) =>
            c.id.startsWith(id + ".") ||
            (id === "yomni.interaction" &&
              c.id.startsWith("yomni.host.interaction.")),
        ),
    };
  }
  publicCall(source: PublicSource, operation: string, input: unknown) {
    const id = publicCommandId(operation);
    if (!isPublicCommand(id)) throw new Error("Unknown public command");
    return this.sourceCommand(source, id, input);
  }
  registerHostCommands(
    owner: string,
    commands: readonly import("@yomni/contracts").PluginCommandContribution[],
  ) {
    this.hostCommandDisposers.push(
      this.runtime.commands.register(
        owner,
        commands,
        new AbortController().signal,
        true,
      ),
    );
  }
  sourceCommand(source: PublicSource, id: string, input: unknown) {
    return this.publicCommandSources.run(source, () =>
      this.operations.run(source.context, () =>
        this.runtime.commands.executeBound(
          source.owner,
          id,
          input,
          { ...source.context, signal: source.signal },
          source.request,
          [id],
          0,
          undefined,
          source.commandAuthority,
        ),
      ),
    );
  }
  onTaskChanged(listener: () => void): () => void {
    return this.runtime.tasks.subscribe(listener);
  }
  taskSnapshots() {
    return this.runtime.tasks.list();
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
  private readonly configurationWorkspaces = new Map<string, string>();
  private readonly configurationSessions = new Set<string>();
  private readonly requestedConfigurationWorkspaces = new Map<
    string,
    { projectId: string; sessionId: string; path: string }
  >();
  private queue = Promise.resolve();
  private readonly compositionTransaction = new AsyncLocalStorage<{
    active: boolean;
  }>();
  constructor(
    private readonly file: string,
    private readonly storageRoot: string,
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
        ...(options.developmentDefaults
          ? { developmentDefaults: options.developmentDefaults }
          : {}),
        ...(this.overlayCompositionPath
          ? { overlayPath: this.overlayCompositionPath }
          : {}),
        scopeRequested: (projectId, sessionId) => {
          if (projectId === "independent" && sessionId)
            this.configurationSessions.add(sessionId);
        },
        ...(options.configurationScopeCommitted
          ? { scopeCommitted: options.configurationScopeCommitted }
          : {}),
      },
    );
    const webPages: (
      id: string,
      ownerSignal: AbortSignal,
    ) => import("@yomni/contracts").WebPagesApi = (id, ownerSignal) => ({
      execute: async (command, context) => {
        if (
          !this.runtime.available(id) ||
          !this.sources
            .get(id)
            ?.manifest.permissions.includes("yomni.browser.control")
        )
          throw new Error("Browser capability unavailable");
        if (
          (command.type === "extensions-load" ||
            (command.type === "cdp" &&
              command.method === "DOM.setFileInputFiles")) &&
          !this.sources.get(id)?.manifest.permissions.includes("yomni.fs.read")
        )
          throw new Error("Workspace read permission required");
        ownerSignal.throwIfAborted();
        const signal = AbortSignal.any([context.signal, ownerSignal]);
        signal.throwIfAborted();
        if (!this.webPages) throw new Error("Browser host unavailable");
        return this.webPages(id, command, { ...context, signal }, ownerSignal);
      },
    });
    const createLocalData = (id: string, signal: AbortSignal) => {
      const account = this.publicCapabilities.accountSignal;
      return localData(
        id,
        () => !signal.aborted && !account.aborted,
        () =>
          !!this.sources
            .get(id)
            ?.manifest.permissions.includes("yomni.browser.control"),
        (permission) =>
          !!this.sources.get(id)?.manifest.permissions.includes(permission),
      );
    };
    const panels: (id: string) => import("@yomni/contracts").PluginPanelsApi = (
      id,
    ) => ({
      open: async (panelId, resource, context, options) => {
        if (!this.runtime.available(id))
          throw new Error("Panel capability unavailable");
        context.signal.throwIfAborted();
        if (!this.panels) throw new Error("Panel host unavailable");
        if (!options?.splitFrom) return this.panels(id, panelId, resource, context);
        const authority = this.runtime.commands.authority(context);
        const source = authority?.originRequest;
        if (
          this.runtime.commands.currentContext() !== context ||
          !authority ||
          authority.readOnly ||
          source?.id !== panelId ||
          source.sessionId !== context.sessionId ||
          (source.resource ?? "") !== (options.splitFrom.resource ?? "")
        )
          throw new Error("Panel split requires its originating panel command");
        return this.panels(id, panelId, resource, context, false, options);
      },
      reveal: async (panelId, resource, context, target) => {
        if (!this.runtime.available(id) ||
          this.runtime.commands.currentContext() !== context ||
          this.runtime.commands.authority(context)?.readOnly)
          throw new Error("Panel navigation requires an active interactive command");
        context.signal.throwIfAborted();
        if (!this.revealPanel) throw new Error("Panel navigation unavailable");
        return this.revealPanel(id, panelId, resource, context, target);
      },
      revealTask: async (panelId, resource, task) => {
        const command = this.runtime.commands.currentContext();
        const authority = command && this.runtime.commands.authority(command);
        const call = this.runtime.currentServiceCall(id);
        if (!this.runtime.available(id) || !command || !authority?.originRequest ||
          authority.readOnly || call?.callerAuthority?.readOnly || !call?.caller || !call.sessionId ||
          !command.projectId || call.projectId !== command.projectId ||
          authority.originRequest.sessionId !== command.sessionId ||
          !this.canSchedule(call.caller, command.projectId) || !this.revealPanel)
          throw new Error("Open the scheduled task from its managing conversation.");
        const verify = () => {
          command.signal.throwIfAborted();
          call.signal.throwIfAborted();
          if (this.runtime.currentServiceCall(id) !== call)
            throw new Error("Task provider invocation expired.");
        };
        await this.revealPanel(id, panelId, resource, command, { sessionId: call.sessionId, assertAvailable: verify }, {
          caller: call.caller, surface: authority.originRequest.id, taskId: task.taskId, workbenchId: task.workbenchId,
        });
      },
      close: async (panelId, resource, context) => {
        if (!this.runtime.available(id))
          throw new Error("Panel capability unavailable");
        context.signal.throwIfAborted();
        if (!this.panels) throw new Error("Panel host unavailable");
        return this.panels(id, panelId, resource, context, true);
      },
    });
    this.runtime = new PluginRuntime(
      [
        {
          context: (
            entry,
          ): import("@yomni/contracts").DesktopPluginCapabilities => {
            const id = entry.source.manifest.id;
            const permissions = entry.source.manifest.permissions;
            return {
              ...(permissions.some((permission) =>
                ["yomni.storage.read", "yomni.storage.write"].includes(
                  permission,
                ),
              )
                ? { localData: createLocalData(id, entry.lifetime!.signal) }
                : {}),
              ...(permissions.includes("yomni.browser.control")
                ? { webPages: webPages(id, entry.lifetime!.signal) }
                : {}),
              panels: panels(id),
            };
          },
        },
        {
          context: (entry) => ({
            ...(entry.source.manifest.permissions.includes(
              "yomni.browser.control",
            )
              ? {
                  sandboxDocuments: {
                    preview: async (
                      input: import("@yomni/contracts").SandboxPreviewInput,
                      context: import("@yomni/contracts").ToolContext,
                    ) => {
                      const owner = entry.source.manifest.id;
                      if (
                        !this.runtime.available(owner) ||
                        !this.sandboxDocuments
                      )
                        throw new Error("Sandbox documents unavailable");
                      const signal = AbortSignal.any([
                        context.signal,
                        entry.controller!.signal,
                        this.runtime.lifetime(owner).signal,
                      ]);
                      signal.throwIfAborted();
                      return this.sandboxDocuments(owner, input, {
                        ...context,
                        signal,
                      });
                    },
                  },
                }
              : {}),
            command: backendCommandClient({
              owner: entry.source.manifest.id,
              activation: entry.controller!.signal,
              registry: this.runtime.commands,
              current: () => this.operations.getStore(),
              serviceContext: () =>
                this.runtime.currentServiceCall(entry.source.manifest.id),
              callPolicy: () => this.runtime.currentCallPolicy(),
              resourceSignal: () =>
                AbortSignal.any([
                  this.runtime.lifetime(entry.source.manifest.id).signal,
                  this.publicCapabilities.accountSignal,
                ]),
              onResult: (id, input, result, context, signal) => {
                if (
                  id === "yomni.process.start" &&
                  context.toolCallId &&
                  (input as { mode?: string })?.mode === "pipe"
                )
                  this.processCommands?.bindOperation(
                    (result as import("@yomni/contracts").ProcessSnapshot)
                      .processId,
                    signal,
                  );
              },
            }),
            processPort: (
              (activation) =>
              (
                context: import("@yomni/contracts").ToolContext,
                processId: string,
              ) => {
                activation.throwIfAborted();
                if (!this.processCommands)
                  throw new Error("Process host unavailable");
                return this.processCommands.port(
                  entry.source.manifest.id,
                  processId,
                  context,
                );
              }
            )(entry.controller!.signal),
            public: (context?: import("@yomni/contracts").ToolContext) => {
              context ??= this.runtime.commands.currentContext() ??
                this.operations.getStore() ?? {
                  sessionId: "",
                  runId: "",
                  signal: entry.controller!.signal,
                };
              const window =
                this.publicCommandSources.getStore()?.window ??
                findNativeWindow() ??
                BrowserWindow.getFocusedWindow() ??
                undefined;
              const source = this.publicSource(
                entry.source.manifest.id,
                context,
                {
                  id: entry.source.manifest.id,
                  sessionId: context.sessionId,
                  locale: "en",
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
        desktopWindowsExtension(
          (id) => this.runtime.available(id),
          () => this.desktopWindows,
        ),
      ],
      (id) => this.pluginEnabled(id),
      async (id) => {
        const path = join(storageRoot, id);
        await mkdir(path, { recursive: true });
        return path;
      },
      (event) => this.notify(event),
      (id) => ({ read: async () => this.config.fresh(id) }),
      this.options.diagnostics
        ? (event) => this.options.diagnostics!.runtime(
            event, this.sources.get(event.owner)?.manifest.version,
          )
        : undefined,
    );
    this.publicCapabilities = new PublicCapabilityService(this.runtime);
  }
  async initialize(
    beforeActivate?: () => Promise<void>,
    initialSlot?: string,
  ): Promise<void> {
    const relatedRoots = async (context: import("@yomni/contracts").ToolContext, callers: readonly string[]) => {
      if (!context.sessionId || !callers.length || !callers.every(owner =>
        this.runtime.available(owner) && this.runtime.holdsPermission(owner,"yomni.workspace-resources.read-folders")
      )) return [];
      return (await this.options.conversationFolderRoots?.(context)) ?? [];
    };
    this.fileCommands = new FileCommandService(
      join(dirname(this.file), "plugin-file-grants.json"),
      (owner) => {
        const source = this.sources.get(owner);
        return source && manifestFingerprint(source.manifest);
      },
      this.options.importChatFile,
      async (context) =>
        this.options.directoryGrants?.roots({
          ...(context.projectId ? { projectId: context.projectId } : {}),
          ...(context.sessionId ? { sessionId: context.sessionId } : {}),
        }) ?? [],
      relatedRoots,
    );
    await profileStartup("plugins.file-grants", () =>
      this.fileCommands!.initialize(),
    );
    this.fileCommands.register(this.runtime);
    const providerDefaults = new DefaultProviderStore(
      join(dirname(this.file), "default-providers.json"),
    );
    await profileStartup("plugins.provider-defaults", () =>
      providerDefaults.initialize(),
    );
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
    await profileStartup("plugins.provider-approvals", () =>
      this.providerDelegations!.initialize(),
    );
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
    this.hostCommandDisposers.push(
      this.runtime.commands.register(
        "yomni.host.interactions",
        PUBLIC_COMMAND_DEFINITIONS.map((definition) => ({
          ...definition,
          run: (input, execution) => {
            const caller = execution.callers?.at(-1);
            if (!caller) throw new Error("Public command source unavailable");
            const original = this.publicCommandSources.getStore();
            const source = this.publicSource(
              caller,
              execution.context,
              execution.request,
              original
                ? original.window
                : (findNativeWindow() ?? BrowserWindow.getFocusedWindow() ?? undefined),
              original?.viewId,
              original?.allowed,
            );
            return this.publicCapabilities.call(
              { ...source, commandAuthority: execution.callerPolicy },
              publicCommandOperation(definition.id),
              input,
            );
          },
        })),
        new AbortController().signal,
        true,
      ),
    );
    registerFileNavigation(this.runtime, async (path, execution) => {
      const source = this.publicCommandSources.getStore();
      const window = source?.window ?? findNativeWindow();
      if (
        !window ||
        window.isDestroyed() ||
        (source && source.context.sessionId !== execution.context.sessionId)
      )
        return;
      const destination = await this.options.workspaceFileNavigation?.(
        path,
        execution.context,
      );
      return destination && { ...destination, window };
    });
    registerAttachmentCapabilities(this.runtime);
    registerClipboardCommands(this.runtime, writeClipboardText);
    if (this.options.profileRoot && this.options.terminalAccount)
      this.retainedTerminals = new PtyRetention(
        this.options.profileRoot, this.profile, this.options.terminalAccount,
      );
    this.processCommands = new ProcessCommandService(
      this.runtime,
      () => this.publicCapabilities.accountSignal,
      undefined,
      async (context) => {
        const path = await this.options
          .configurationWorkspace?.(context.projectId, context.sessionId)
          .catch(() => undefined);
        return !!path && path === context.workspacePath;
      },
      relatedRoots,
      this.retainedTerminals,
      this.options.diagnostics,
    );
    this.processCommands.register();
    const processes = this.processCommands;
    registerBrowserNavigation(this.runtime, {
      forwardLoopback: (processId, target, execution, signal) =>
        processes.forwardBrowserLoopback(processId, target, execution, signal),
      openExternal: (url) => shell.openExternal(url),
    });
    // Composition needs both stores, but each reads its own profile files.
    const stores = await Promise.allSettled([
      profileStartup("plugins.config", () => this.config.initialize()),
      profileStartup("plugins.grants", () => this.grants.initialize()),
    ]);
    for (const store of stores)
      if (store.status === "rejected") throw store.reason;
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
    for (const id of this.prefs.pendingDataCleanup ?? []) {
      try {
        await this.settleDataCleanup(id);
      } catch (cause) {
        console.error(
          "[PluginService] deferred data cleanup failed",
          id,
          cause,
        );
      }
    }
    for (const source of this.supplied) this.register(source, "installed");
    for (const source of this.options.embeddedSources ?? []) {
      if (this.sources.has(source.manifest.id))
        throw new Error("Duplicate embedded plugin: " + source.manifest.id);
      this.register(source, "bundled");
      this.bundledSources.set(source.manifest.id, source);
    }
    const scanned = await profileStartup("plugins.discovery", () =>
      scanPluginDirectories(this.options.pluginDirectories ?? [], {
        discovery: "metadata",
        ...(this.options.shippedPluginDirectories
          ? { shipped: this.options.shippedPluginDirectories }
          : {}),
      }),
    );
    for (const error of scanned.errors)
      this.discoveryErrors.set(error.id, error.message);
    for (const source of scanned.sources) {
      if (this.prefs.removedBundled?.includes(source.manifest.id)) continue;
      if (this.sources.has(source.manifest.id)) {
        this.discoveryErrors.set(
          source.manifest.id,
          "Plugin id already provided by another plugin directory",
        );
        continue;
      }
      const directory = this.options.trustedBundled?.[source.manifest.id];
      const expected = directory && await realpath(directory).catch(() => undefined);
      const bundled = expected && source.resourcePath === expected
        ? { ...source, trustedBundled: true as const }
        : source;
      if (bundled.trustedBundled) this.trustedBundled.add(source.manifest.id);
      this.register(bundled, "bundled");
      this.bundledSources.set(source.manifest.id, bundled);
    }
    // Explicit installed selections stay pinned until a reviewed switch or removal.
    for (const record of this.prefs.installed) {
      try {
        const source = await localPluginSource(record.directory, {
          revision: record.revision?.digest,
          discovery: "metadata",
        });
        if (source.manifest.id !== record.id)
          throw new Error("Plugin ID changed; re-import required");
        const previousManifest = JSON.parse(record.manifest);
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
    await profileStartup("plugins.composition", () => this.refresh());
    await this.adoptBundleSelections();
    await profileStartup("plugins.before-activate", () => beforeActivate?.());
    await profileStartup("plugins.activation", () =>
      this.reconcile(true, initialSlot),
    );
    this.activationReady = true;
  }
  private startupCompletion: Promise<void> | undefined;
  finishStartup(): Promise<void> {
    return (this.startupCompletion ??= profileStartup(
      "plugins.background-activation",
      async () => {
        await this.runtime.finishStartup((batch) => this.serialize(batch));
        this.dependentCatalog = undefined;
        this.notify();
      },
    ));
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
  private async settleDataCleanup(id: string): Promise<void> {
    if (!this.prefs.pendingDataCleanup?.includes(id)) return;
    const root = resolve(this.storageRoot);
    const directory = resolve(root, id);
    if (dirname(directory) !== root)
      throw new Error("Invalid plugin storage directory");
    await this.options.clearLocalData?.(id);
    await rm(directory, { recursive: true, force: true });
    await this.savePreferences({
      ...this.prefs,
      pendingDataCleanup: this.prefs.pendingDataCleanup.filter(
        (pending) => pending !== id,
      ),
    });
  }
  private async settleCompositionDisable(id: string): Promise<void> {
    if (!this.prefs.pendingCompositionDisable?.includes(id)) return;
    await this.writeLayer(this.globalCompositionPath, id, false);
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
    mode: "source" | "validate" = "source",
  ): Promise<string> {
    const asset = await this.readHostRenderer(owner, projectId, name);
    if (asset.mime !== "text/javascript")
      throw new Error("Invalid host renderer module");
    // Panel admission needs the same grant, lifetime and MIME checks as
    // a module load, but has no consumer for a multi-megabyte JS string.
    return mode === "validate" ? "" : new TextDecoder().decode(asset.body);
  }
  async hostRendererAsset(
    owner: string,
    projectId: string,
    name: string,
    path: string,
  ) {
    return this.readHostRenderer(owner, projectId, name, path);
  }
  private async readHostRenderer(owner: string, projectId: string, name: string, path?: string) {
    const source = this.sources.get(owner);
    const definition = source?.manifest.hostRenderers?.[name];
    if (!definition || !source.readFrontend)
      throw new Error("Host renderer unavailable");
    const admitted = () =>
      source === this.sources.get(owner) &&
      this.isGranted(owner, source) &&
      (this.runtime.available(owner) ||
        (this.runtime.presentationAvailable(owner) &&
          source.manifest.declarations?.consumes?.slots?.some((slot) => {
            const component = slot.content.component;
            return (
              typeof component === "object" &&
              component !== null &&
              "module" in component &&
              component.module === name
            );
          })));
    if (!admitted()) throw new Error("Host renderer unavailable");
    const signal = this.runtime.presentationSignal(owner);
    // Only locked, trusted packages have immutable application-level code.
    // Check admission on both sides of the await even for a cache hit.
    // The general asset API still returns independently read mutable bytes.
    const readEntry = () => {
      if (source.trustedBundled && this.origins.get(owner) === "bundled") {
        return this.rendererAssets.read(
          { level: "application" }, JSON.stringify([owner, name, definition.entry]),
          JSON.stringify([this.rendererGeneration(source), this.rendererGeneration(signal)]),
          () => source.readFrontend!(name, definition.entry),
        );
      }
      const reads = this.rendererReads ??= new WeakMap();
      let entries = reads.get(signal);
      if (!entries) {
        entries = new Map();
        reads.set(signal, entries);
      }
      const key = JSON.stringify([owner, projectId, name, definition.entry]);
      const current = entries.get(key);
      if (current?.source === source) return current.pending;
      const pending = source.readFrontend!(name, definition.entry).finally(() => {
        if (entries.get(key)?.pending === pending) entries.delete(key);
      });
      entries.set(key, { source, pending });
      return pending;
    };
    const asset = await cancellable(
      path === undefined ? readEntry() : source.readFrontend(name, path),
      signal,
    );
    signal.throwIfAborted();
    if (!admitted()) throw new Error("Host renderer unavailable");
    return asset;
  }
  private isGranted(id: string, source: PluginSource): boolean {
    if (this.development.get(id)?.source === source) return true;
    if (
      this.prefs.pendingCompositionDisable?.includes(id) ||
      this.prefs.pendingGrantRevocation?.includes(id) ||
      this.prefs.pendingConfigCleanup?.includes(id) ||
      this.prefs.pendingDataCleanup?.includes(id)
    )
      return false;
    return (
      (this.options.embeddedSources?.includes(source) ?? false) ||
      (this.trustedBundled.has(id) && this.origins.get(id) === "bundled") ||
      this.grants.isGranted(id, source.manifest)
    );
  }
  async configurationDirectory(
    projectId: string,
    sessionId?: string,
  ): Promise<string | undefined> {
    const path = await this.options.configurationWorkspace?.(
      projectId === "independent" || !projectId ? undefined : projectId,
      sessionId,
    );
    if (path && sessionId)
      this.requestedConfigurationWorkspaces.set(sessionId, {
        projectId,
        sessionId,
        path,
      });
    return path;
  }
  async prepareConfiguration(context: import("@yomni/contracts").ToolContext) {
    await this.serialize(async () => {
      await this.config.refresh(context.projectId ?? null, context.sessionId);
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
    const next = new Map<string | null, ResolvedComposition>();
    next.set(null, await this.resolveScope(null));
    for (const scope of this.config.scopes())
      if (scope.projectId && scope.projectId !== "independent")
        next.set(scope.projectId, await this.resolveScope(scope.projectId));
    const workspaces: { projectId: string; sessionId: string; path: string }[] =
      [];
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
    this.dependentCatalog = undefined;
    this.config.retainScopes(
      new Set([...next.keys()].map((key) => key ?? "global")),
    );
  }
  private async resolveScope(
    projectId: string | null,
    sessionId?: string,
  ): Promise<ResolvedComposition> {
    const layers = await this.config.refresh(projectId, sessionId);
    // Scoped config keeps its own revision-checked editor; composition only
    // reads the outcome so there is a single place that decides a value.
    const withConfig: CompositionLayer[] = layers.map((layer) => {
      const profile = layer.document?.profiles?.[this.profile];
      if (!profile) return layer;
      const plugins = layer.level === "project" ? {} : { ...profile.plugins };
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
    if (this.options.embeddedSources?.length)
      withConfig.unshift({
        level: "default",
        path: "embedded plugins",
        document: {
          version: 1,
          profiles: {
            [this.profile]: {
              plugins: Object.fromEntries(
                this.options.embeddedSources.map((source) => [
                  source.manifest.id,
                  { enabled: true },
                ]),
              ),
            },
          },
        },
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
      layers: withConfig,
      known: [...this.sources.keys()],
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
    const context = this.operations.getStore();
    const key =
      projectId === "independent" && context?.projectId === projectId
        ? configurationScopeKey(projectId, context.sessionId)
        : projectId;
    return (
      (key ? this.snapshot.get(key) : undefined) ?? this.snapshot.get(null)
    );
  }
  /** Installation preflight checks explicit service bindings in every loaded scope. */
  installationBindings(): readonly import("@yomni/contracts").ServiceBindings[] {
    return [...this.snapshot.values()].map(
      (scope) => scope.serviceBindings ?? {},
    );
  }
  /** Inspect the resolved composition, including provenance, for `dump`. */
  dump(projectId?: string): unknown {
    const resolved = this.resolved(projectId);
    return resolved ? dumpComposition(resolved) : undefined;
  }
  /** Business catalogs filter resource visibility; they never control activation. */
  list(projectId: string | null = "", sessionId?: string) {
    if (sessionId)
      return this.operations.run(
        {
          ...(projectId ? { projectId } : {}),
          sessionId,
          runId: "catalog",
          signal: AbortSignal.any([]),
        },
        () => this.listInContext(projectId ?? undefined),
      );
    return this.listInContext(projectId ?? undefined);
  }
  private listInContext(
    projectId?: string,
    selection?: import("@yomni/contracts/plugin-catalog").PluginCatalogSelection,
  ): {
    plugins: PluginStatus[];
    errors: { id: string; message: string }[];
    configurationDiagnostics: {
      level: CompositionLayer["level"];
      severity: "error" | "warning";
      message: string;
    }[];
  } {
    const global = this.resolved();
    return {
      plugins: this.runtime.list(selection).map((item) => {
        const id = item.manifest.id;
        const globalEntry = global?.plugins[id];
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
          ...(this.prefs.installed.find((record) => record.id === id)?.revision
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
            this.prefs.installed.some((record) => record.id === id) ||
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
          pendingGrant: (globalEntry?.enabled ?? false) && !granted,
          effectiveEnabled: this.runtime.available(id),
          serviceConnections: this.serviceConnections(id),
          issues: [...(globalEntry?.issues ?? [])],
        };
      }),
      errors: [...this.discoveryErrors].map(([id, message]) => ({
        id,
        message,
      })),
      configurationDiagnostics: this.compositionWarnings(projectId ?? ""),
    };
  }
  /** Read prepared state. A new scope is admitted once; explicit rescan stays separate. */
  async readCatalog(
    projectId: string,
    sessionId?: string,
    refresh = false,
    selection?: import("@yomni/contracts/plugin-catalog").PluginCatalogSelection,
  ) {
    if (refresh) await this.refreshCatalog();
    return this.listInContext(undefined, selection);
  }
  private catalogRefresh: Promise<void> | undefined;
  private refreshCatalog(): Promise<void> {
    // A rescan is shared, never the projection. Build only the result the
    // caller actually needs once the new state is available.
    return this.catalogRefresh ??= this.serialize(async () => {
      await this.refresh();
      await this.reconcile(false);
    }).finally(() => {
      this.catalogRefresh = undefined;
    });
  }
  async listFresh(projectId: string, sessionId?: string) {
    if (projectId) await this.config.refresh(projectId, sessionId);
    await this.refreshCatalog();
    return this.list(projectId, sessionId);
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
  translations(_projectId?: string) {
    return this.runtime.translations
      .list()
      .filter((entry) => this.runtime.available(entry.ownerPluginId))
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
          this.prefs.pendingDataCleanup?.includes(id) ||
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
          const state = this.list(null).plugins.find(
            (item) => item.manifest.id === source.manifest.id,
          );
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
    kind: "plugin" = "plugin",
    revision?: { id: string; digest: string },
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      const root = await realpath(directory);
      const source = await localPluginSource(root, {
        revision: revision?.digest,
      });
      const id = source.manifest.id;
      if (this.pendingUninstallRefresh.has(id))
        throw new HostError(
          "INVALID_STATE",
          "plugin-lifecycle",
          "Plugin uninstall refresh must be retried before reinstall",
          false,
        );
      if (
        this.sources.has(id) ||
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
      await this.settleDataCleanup(id);
      const next: Preferences = {
        ...this.prefs,
        installed: [
          ...this.prefs.installed,
          {
            id,
            directory: root,
            manifest: JSON.stringify(source.manifest),
            kind,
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
      try {
        this.register(source, "installed");
        registered = true;
        await this.refresh();
        await writeJson(this.file, next);
        this.prefs = next;
      } catch (cause) {
        if (registered) {
          const rollbackErrors: unknown[] = [];
          try {
            await this.runtime.remove(id);
          } catch (error) {
            rollbackErrors.push(error);
          }
          this.sources.delete(id);
          this.origins.delete(id);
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
      packageName: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.packageName,
      registry: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.registry,
      archiveSha256: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.archiveSha256,
      source: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.source,
      repository: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.repository,
      bundleId: this.prefs.installed.find(
        (item) => item.id === source.manifest.id,
      )?.package?.bundleId,
    }));
  }
  /** Internal cache references include broken installs as well as loaded sources. */
  installationDirectories(): readonly string[] {
    return [
      ...this.prefs.installed.map((item) => item.directory),
      ...[...this.sources.values()]
        .map((source) => source.resourcePath)
        .filter((path): path is string => !!path),
    ];
  }
  dependents(id: string) {
    if (!this.dependentCatalog) {
      // Include stopped consumers in management previews, using the same
      // permission, dependency and service edges as runtime activation.
      const current = this.runtime.dependencyPlan();
      const bindings = { ...current.bindings };
      for (const [owner, values] of Object.entries(
        this.resolved()?.serviceBindings ?? {},
      ))
        bindings[owner] = { ...bindings[owner], ...values };
      const plan = resolvePluginDependencyPlan(
        [...this.sources.values()].map((source) => source.manifest),
        new Set(this.sources.keys()),
        bindings,
      );
      this.dependentCatalog = new Map(
        [...this.sources.keys()].map((provider) => [
          provider,
          dependencyImpact(plan, [provider])
            .affected.filter((consumer) => consumer !== provider)
            .flatMap((consumer) => {
              const source = this.sources.get(consumer);
              return source
                ? [{ id: consumer, name: source.manifest.name }]
                : [];
            }),
        ]),
      );
    }
    return [
      ...new Map(
        [
          ...(this.dependentCatalog.get(id) ?? []),
          ...[...this.sources.values()]
            .filter((source) =>
              source.manifest.bundle?.members.some(
                (member) => member.id === id,
              ),
            )
            .map((source) => ({
              id: source.manifest.id,
              name: source.manifest.name,
            })),
        ].map((item) => [item.id, item]),
      ).values(),
    ];
  }
  /** All targets remain stopped until the complete package set is committed. */
  installPackages(
    packages: {
      folder: string;
      record: import("@yomni/contracts").PluginPackageRecord;
    }[],
    approvals: import("@yomni/contracts").PluginManifest[] = [],
    expected?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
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
      const layerPaths = new Set([this.globalCompositionPath]);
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
      const activeBefore = new Set(
        this.runtime
          .list()
          .filter((item) => item.state === "active")
          .map((item) => item.manifest.id),
      );
      const affected = new Set(approvals.map((manifest) => manifest.id));
      const future = new Map(
        [...this.sources.values()].map((source) => [
          source.manifest.id,
          source.manifest,
        ]),
      );
      for (const item of packages) {
        signal?.throwIfAborted();
        const source = await localPluginSource(item.folder, undefined);
        future.set(source.manifest.id, source.manifest);
        affected.add(source.manifest.id);
      }
      for (const manifest of future.values())
        for (const member of manifest.bundle?.members ?? [])
          if (
            (affected.has(manifest.id) || affected.has(member.id)) &&
            future.get(member.id)?.version !== member.version
          )
            throw new Error(
              `Bundle member version conflict: ${manifest.name} requires ${member.id}@${member.version}`,
            );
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
      const changed = new Set<string>();
      try {
        for (const item of packages) {
          signal?.throwIfAborted();
          const source = await localPluginSource(item.folder, undefined);
          changed.add(source.manifest.id);
          await this.installPackageNow(item.folder, item.record, signal);
        }
        for (const manifest of approvals) {
          signal?.throwIfAborted();
          const source = this.sources.get(manifest.id);
          if (!source || !isDeepStrictEqual(source.manifest, manifest))
            throw new Error(`Approval manifest changed: ${manifest.id}`);
          changed.add(manifest.id);
          await this.grants.grant(manifest.id, manifest);
        }
        for (const id of affected) {
          const source = this.sources.get(id);
          if (!sources.has(id) || !source) continue;
          if (
            source.manifest.bundle &&
            requested.get(null)?.plugins[id]?.enabled &&
            this.enableManifests(id).every((manifest) =>
              this.isGranted(manifest.id, this.sources.get(manifest.id)!),
            )
          ) {
            await this.setBundleEnabled(source, true, signal);
            continue;
          }
          if (requested.get(null)?.plugins[id]?.enabled)
            await this.enableDependencies(source);
        }
        await this.refresh();
        if (this.activationReady) await this.reconcile(false);
        const inactive = [...activeBefore].filter(
          (id) =>
            // A changed renderer declaration needs the ordinary enable review.
            // It is a successfully installed, stopped update, not an activation failure.
            this.isGranted(id, this.sources.get(id)!) &&
            this.runtime.list().find((item) => item.manifest.id === id)
              ?.state !== "active",
        );
        if (inactive.length)
          throw new Error(
            `Updated plugin activation failed: ${inactive.join(", ")}`,
          );
        signal?.throwIfAborted();
        await writeJson(this.file, this.prefs);
        signal?.throwIfAborted();
        this.notify();
        for (const id of changed) this.notify({ owner: id, codeChanged: true });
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
        if (this.activationReady) await this.reconcile(false);
        this.notify();
        throw cause;
      }
    });
  }
  /** Market packages are inert until the ordinary trust/enable flow. Only replace stopped managed packages. */
  installPackage(
    directory: string,
    record: import("@yomni/contracts").PluginPackageRecord,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.installPackages(
      [{ folder: directory, record }],
      [],
      undefined,
      signal,
    );
  }
  private async installPackageNow(
    directory: string,
    record: import("@yomni/contracts").PluginPackageRecord,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const root = await realpath(directory);
    const boundary = await installationBoundary(root);
    if (!boundary || boundary.generation !== record.digest)
      throw new Error("Verified installation required");
    const prepared = await boundary.check();
    if (
      (prepared.member?.packageName ?? prepared.receipt.packageName) !==
        record.packageName ||
      (prepared.member?.manifest.version ?? prepared.receipt.version) !==
        record.version ||
      (prepared.member && prepared.receipt.id !== record.bundleId) ||
      prepared.receipt.npmSha256 !== record.archiveSha256
    )
      throw new Error("Plugin installation record mismatch");
    const source = await localPluginSource(root);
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
    await this.settleDataCleanup(id);
    const previous = this.prefs.installed.find((item) => item.id === id);
    const previousSource = this.sources.get(id);
    const previousOrigin = this.origins.get(id) ?? "installed";
    const approved =
      !!previousSource &&
      this.isGranted(id, previousSource) &&
      samePluginApproval(previousSource.manifest, source.manifest) &&
      !!previous?.package &&
      previous.package.packageName === record.packageName &&
      previous.package.registry === record.registry;
    if (
      previous?.package &&
      record.source !== "local" &&
      (previous.package.packageName !== record.packageName ||
        previous.package.registry !== record.registry)
    )
      throw new Error("Plugin update publisher changed");
    if (previousSource && !previous?.package && previousOrigin !== "bundled")
      throw new Error(
        "同名插件已由目录导入安装，请先在已安装列表中移除后再试 / This plugin is a directory import; it cannot be replaced by a market package",
      );
    if (
      previousSource &&
      JSON.stringify(source.manifest.config ?? {}) !==
        JSON.stringify(previousSource.manifest.config ?? {})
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
    signal?.throwIfAborted();
    await this.runtime.remove(id);
    signal?.throwIfAborted();
    this.sources.delete(id);
    await this.grants.revoke(id);
    signal?.throwIfAborted();
    if (!previousSource)
      await this.writeLayer(this.globalCompositionPath, id, false);
    signal?.throwIfAborted();
    this.register(source, "installed");
    if (approved) await this.grants.grant(id, source.manifest);
    signal?.throwIfAborted();
    this.prefs = next;
    this.discoveryErrors.delete(id);
  }
  /** Commit a generated revision and its activation together, restoring the prior installation on failure. */
  deployRevision(
    id: string,
    directory: string,
    revision: { id: string; digest: string },
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      const previous = this.prefs.installed.find((item) => item.id === id);
      const previousSource = this.sources.get(id);
      if (
        (previousSource || previous) &&
        (!previous?.revision || this.origins.get(id) !== "installed")
      )
        throw new Error(
          "Choose a new plugin ID; an existing package or development plugin uses this ID",
        );
      if (
        this.uninstallAwaitingRuntimeRemoval(id) ||
        this.pendingUninstallRefresh.has(id)
      )
        throw new Error(
          "Finish uninstalling this plugin before installing it again",
        );
      const root = await realpath(directory);
      const source = await localPluginSource(root, {
        revision: revision.digest,
      });
      if (source.manifest.id !== id)
        throw new Error("Revision plugin identity mismatch");
      if (
        previousSource &&
        JSON.stringify(previousSource.manifest.config ?? {}) !==
          JSON.stringify(source.manifest.config ?? {})
      )
        throw new Error(
          "Plugin settings changed; preserve the existing configuration schema or use a new plugin ID",
        );
      this.requiredDependencies(source);
      const before = structuredClone(this.prefs);
      const granted =
        previousSource && this.grants.isGranted(id, previousSource.manifest);
      const wasActive = this.runtime.available(id);
      const layer = await readFile(this.globalCompositionPath).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        },
      );
      try {
        await this.runtime.remove(id);
        this.sources.delete(id);
        await this.grants.revoke(id);
        signal?.throwIfAborted();
        this.register(source, "installed");
        this.prefs = {
          ...this.prefs,
          installed: [
            ...this.prefs.installed.filter((item) => item.id !== id),
            {
              id,
              directory: root,
              manifest: JSON.stringify(source.manifest),
              kind: "plugin",
              revision,
            },
          ],
        };
        await this.grants.grant(id, source.manifest);
        await this.writeEnabled(id, true);
        await this.enableDependencies(source);
        await this.refresh();
        await this.reconcile(false);
        await this.runtime.demand(id);
        if (!this.runtime.available(id))
          throw new Error(
            "Generated plugin could not start; previous revision retained",
          );
        signal?.throwIfAborted();
        await writeJson(this.file, this.prefs);
        this.notify({ owner: id, codeChanged: true });
      } catch (error) {
        await this.runtime.remove(id);
        this.sources.delete(id);
        this.origins.delete(id);
        await this.grants.revoke(id);
        if (previousSource) {
          this.register(previousSource, "installed");
          if (granted) await this.grants.grant(id, previousSource.manifest);
        }
        this.prefs = before;
        await writeJson(this.file, before);
        if (layer) await writeFile(this.globalCompositionPath, layer);
        else await rm(this.globalCompositionPath, { force: true });
        await this.refresh();
        await this.reconcile(false);
        if (wasActive) await this.runtime.demand(id);
        this.notify();
        throw error;
      }
    });
  }
  async openPlugin(
    id: string,
    context: import("@yomni/contracts").ToolContext,
  ): Promise<boolean> {
    context.signal.throwIfAborted();
    const panel = this.uiList(context.projectId ?? "", context.sessionId).find(
      (item) =>
        item.owner === id &&
        uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
    );
    if (!panel || !this.panels) return false;
    await this.panels(id, panel.id, undefined, context);
    return true;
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
      const source = await localPluginSource(root, {
        revision: revision.digest,
      });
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
        false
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
  private requiredDependencies(
    source: PluginSource,
    requireGranted = true,
  ): PluginSource[] {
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
        if (requireGranted && !this.isGranted(dep.id, target))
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
  private async enableDependencies(source: PluginSource) {
    for (const dependency of this.requiredDependencies(source)) {
      await this.writeEnabled(dependency.manifest.id, true);
    }
  }
  /** Every manifest reviewed for a bundle uses the ordinary per-owner grant. */
  private async adoptBundleSelections() {
    const state = structuredClone(
      this.prefs.bundleSelections ?? { claims: {}, baselines: {} },
    );
    const [layer] = await loadCompositionLayers({
      global: this.globalCompositionPath,
    });
    const overrides = layer?.document?.profiles?.[this.profile]?.plugins ?? {};
    let changed = false;
    for (const source of this.sources.values()) {
      const id = source.manifest.id;
      if (
        !source.manifest.bundle ||
        !this.pluginEnabled(id) ||
        Object.hasOwn(state.claims, id)
      )
        continue;
      try {
        const members = resolveBundleMembers(
          source.manifest,
          [...this.sources.values()].map((item) => item.manifest),
        );
        state.claims[id] = members.map((member) => member.id);
        for (const member of members)
          state.baselines[member.id] ??= overrides[member.id]?.enabled === true;
        changed = true;
      } catch {
        /* Missing members remain visible and manageable in the catalog. */
      }
    }
    if (changed)
      await this.savePreferences({ ...this.prefs, bundleSelections: state });
  }
  enableManifests(id: string): import("@yomni/contracts").PluginManifest[] {
    const source = this.sources.get(id);
    if (!source) throw new Error("Plugin not found");
    if (!source.manifest.bundle) return [source.manifest];
    const members = resolveBundleMembers(
      source.manifest,
      [...this.sources.values()].map((item) => item.manifest),
    );
    const targets = members.flatMap((member) => {
      const target = this.sources.get(member.id)!;
      return [
        ...this.requiredDependencies(target, false).map(
          (item) => item.manifest,
        ),
        member,
      ];
    });
    return [
      ...new Map(
        [...targets, source.manifest].map((item) => [item.id, item]),
      ).values(),
    ];
  }
  private async setBundleEnabled(
    source: PluginSource,
    enabled: boolean,
    signal?: AbortSignal,
  ) {
    const id = source.manifest.id;
    const manifests = enabled ? this.enableManifests(id) : [source.manifest];
    const selected = this.prefs.bundleSelections ?? {
      claims: {},
      baselines: {},
    };
    const plan = planBundleSelection(
      selected,
      id,
      manifests.filter((item) => item.id !== id).map((item) => item.id),
      enabled,
      (member) => this.snapshot.get(null)?.plugins[member]?.enabled === true,
    );
    const before = structuredClone(this.prefs);
    const bytes = await readFile(this.globalCompositionPath).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    );
    const grants = new Map(
      manifests.map((manifest) => [
        manifest.id,
        this.isGranted(manifest.id, this.sources.get(manifest.id)!),
      ]),
    );
    try {
      for (const manifest of manifests) {
        signal?.throwIfAborted();
        await this.sources.get(manifest.id)?.verify?.();
      }
      if (enabled)
        for (const manifest of manifests) {
          await this.settleCompositionDisable(manifest.id);
          await this.settleGrantRevocation(manifest.id);
          await this.settleConfigCleanup(manifest.id);
          await this.grants.grant(manifest.id, manifest);
        }
      for (const [member, value] of plan.changes) {
        signal?.throwIfAborted();
        if (
          !value &&
          this.dependents(member).some(
            (consumer) =>
              consumer.id !== id &&
              !plan.changes.has(consumer.id) &&
              this.pluginEnabled(consumer.id),
          )
        )
          continue;
        await this.writeEnabled(member, value);
      }
      await this.writeEnabled(id, enabled);
      await this.savePreferences({
        ...this.prefs,
        bundleSelections: plan.state,
      });
      await this.refresh();
      await this.reconcile();
      signal?.throwIfAborted();
    } catch (error) {
      if (bytes) await writeFile(this.globalCompositionPath, bytes);
      else await rm(this.globalCompositionPath, { force: true });
      await this.savePreferences(before);
      for (const [member, granted] of grants)
        if (!granted) await this.grants.revoke(member);
      await this.refresh();
      await this.reconcile();
      throw error;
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
    enabled: boolean | null,
    expectedRevision?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.serialize(async () => {
      signal?.throwIfAborted();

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
      if (source.manifest.bundle)
        return this.setBundleEnabled(source, enabled === true, signal);
      const required =
        enabled === true ? this.requiredDependencies(source) : [];
      if (enabled === true) {
        for (const target of [...required, source]) await target.verify?.();
        await this.settleCompositionDisable(id);
        await this.settleGrantRevocation(id);
        await this.settleConfigCleanup(id);
      }
      if (required.length) await this.enableDependencies(source);
      await this.writeEnabled(id, enabled);
      if (Object.hasOwn(this.prefs.bundleSelections?.baselines ?? {}, id))
        await this.savePreferences({
          ...this.prefs,
          bundleSelections: {
            ...this.prefs.bundleSelections!,
            baselines: {
              ...this.prefs.bundleSelections!.baselines,
              [id]: enabled === true,
            },
          },
        });
      if (enabled === true) await this.grants.grant(id, source.manifest);
      await this.refresh();
      await this.reconcile();
    });
  }
  private async writeEnabled(id: string, enabled: boolean | null) {
    await setLayerEnabled(
      this.globalCompositionPath,
      this.profile,
      id,
      enabled,
    );
  }

  /**
   * Removes a plugin from the composition and forgets everything the user set
   * for it. A plugin shipped with the application keeps its directory; because
   * it is no longer selected, it stays gone across restarts.
   */
  uninstall(id: string, options: { clearData?: boolean } = {}): Promise<void> {
    return this.serialize(async () => {
      const source = this.sources.get(id);
      if (
        source?.manifest.bundle &&
        !(
          this.origins.get(id) === "bundled" &&
          this.prefs.installed.some((record) => record.id === id)
        )
      ) {
        if (this.development.has(id))
          throw new Error(
            "Disconnect the development plugin before uninstalling",
          );
        this.assertRemovable(id);
        await this.setBundleEnabled(source, false);
        const owned = this.prefs.installed.filter(
          (record) =>
            record.package?.bundleId &&
            (record.package.bundleId === id ||
              source.manifest.bundle!.members.some(
                (member) => member.id === record.id,
              )) &&
            this.snapshot.get(null)?.plugins[record.id]?.enabled !== true,
        );
        await this.uninstallSingle(id, options);
        const remaining = new Set(owned.map((record) => record.id));
        for (;;) {
          const ready = [...remaining].filter(
            (member) => this.dependents(member).length === 0,
          );
          if (!ready.length) break;
          for (const member of ready) {
            await this.uninstallSingle(member, options);
            remaining.delete(member);
          }
        }
        return;
      }
      await this.uninstallSingle(id, options);
    });
  }
  private async uninstallSingle(
    id: string,
    options: { clearData?: boolean },
  ): Promise<void> {
    if (this.development.has(id))
      throw new Error("Disconnect the development plugin before uninstalling");
    if (this.pendingUninstallRefresh.has(id)) {
      await this.finishUninstallWithFeedback(id);
      return;
    }
    if (
      !this.prefs.pendingCompositionDisable?.includes(id) &&
      !this.prefs.pendingGrantRevocation?.includes(id) &&
      (this.prefs.pendingConfigCleanup?.includes(id) ||
        this.prefs.pendingDataCleanup?.includes(id))
    ) {
      await this.settleConfigCleanup(id);
      await this.settleDataCleanup(id);
      await this.refresh();
      await this.reconcile();
      return;
    }
    if (
      !this.sources.has(id) &&
      !this.prefs.installed.some((item) => item.id === id) &&
      !this.prefs.pendingDataCleanup?.includes(id)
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
    if (
      this.origins.get(id) === "bundled" &&
      this.prefs.installed.some((record) => record.id === id)
    ) {
      // An invalid installed selection left the shipped source running.
      // Remove that selection, not the fallback or its live dependents.
      if (options.clearData && this.pluginEnabled(id))
        throw new HostError(
          "CONFLICT",
          "plugin-lifecycle",
          "Disable the bundled version before clearing its shared settings and data.",
          false,
        );
      await this.savePreferences({
        ...this.prefs,
        installed: this.prefs.installed.filter((record) => record.id !== id),
        ...(options.clearData
          ? {
              pendingConfigCleanup: [
                ...new Set([...(this.prefs.pendingConfigCleanup ?? []), id]),
              ],
              pendingDataCleanup: [
                ...new Set([...(this.prefs.pendingDataCleanup ?? []), id]),
              ],
            }
          : {}),
      });
      await this.settleConfigCleanup(id);
      await this.settleDataCleanup(id);
      this.discoveryErrors.delete(id);
      this.notify({ owner: id });
      return;
    }
    this.assertRemovable(id);
    const shipped = this.origins.get(id) === "bundled";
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
      ...(options.clearData
        ? {
            pendingConfigCleanup: [
              ...new Set([...(this.prefs.pendingConfigCleanup ?? []), id]),
            ],
            pendingDataCleanup: [
              ...new Set([...(this.prefs.pendingDataCleanup ?? []), id]),
            ],
          }
        : {}),
    };
    await this.savePreferences(next);
    await this.finishUninstallWithFeedback(id);
  }
  private assertRemovable(id: string): void {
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
  }
  /** Re-register a local directory whose manifest now declares a different ID. */
  reimportChangedId(oldId: string): Promise<string> {
    return this.serialize(async () => {
      const record = this.prefs.installed.find((item) => item.id === oldId);
      if (!record || record.package || this.sources.has(oldId))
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
    // Data removal is opt-in and only runs after the owner has been stopped.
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
    await this.settleDataCleanup(id);
    if (
      this.prefs.pendingCompositionDisable?.includes(id) ||
      this.prefs.pendingGrantRevocation?.includes(id) ||
      this.prefs.pendingConfigCleanup?.includes(id) ||
      this.prefs.pendingDataCleanup?.includes(id)
    )
      throw new Error("Plugin uninstall cleanup remains pending");
    this.pendingUninstallRefresh.delete(id);
  }
  close(): Promise<void> {
    return this.serialize(async () => {
      this.retainedTerminals?.close();
      for (const dispose of this.hostCommandDisposers.splice(0)) dispose();
      this.fileCommands?.dispose();
      await this.runtime.close();
      // Discovery declarations outlive activation, so release their registry
      // reservations when this manager relinquishes the catalog.
      for (const id of this.sources.keys()) await this.runtime.remove(id);
    });
  }
  forgetConfiguration(
    scope: import("@yomni/contracts/configuration-lifecycle").ConfigurationCleanupScope,
  ): Promise<void> {
    return this.serialize(async () => {
      await this.config.forget(scope);
      await this.refresh();
      await this.reconcile();
    });
  }
  private enabled(id: string, projectId?: string): boolean {
    const manifest = this.sources.get(id)?.manifest;
    const workspace = this.operations.getStore()?.workspacePath;
    if (
      workspace?.startsWith("ssh://") &&
      manifest &&
      manifest.permissions.some((permission) =>
        ["yomni.fs.read", "yomni.fs.write", "yomni.process.spawn"].includes(
          permission,
        ),
      ) &&
      !manifest.workspaceTargets?.includes("ssh")
    )
      return false;
    const context = this.operations.getStore();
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
  private pluginEnabled(id: string): boolean {
    const source = this.sources.get(id);
    const entry = this.snapshot.get(null)?.plugins[id];
    return (
      !!source &&
      !!entry?.enabled &&
      !entry.issues.length &&
      this.isGranted(id, source)
    );
  }
  private async reconcile(notify = true, initialSlot?: string): Promise<void> {
    const wanted = new Set<string>();
    const application = this.snapshot.get(null);
    if (application)
      for (const id of requestedPlugins(application))
        if (this.sources.has(id) && this.isGranted(id, this.sources.get(id)!))
          wanted.add(id);
    await this.runtime.reconcile(
      wanted,
      this.resolved()?.serviceBindings ?? {},
      application ? startupPlugins(application) : new Set(),
      initialSlot,
    );
    this.retainedTerminals?.bindingChanged();
    this.dependentCatalog = undefined;
    await this.configurationReady?.();
    if (notify) this.notify();
  }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(() => {
      const transaction = { active: true };
      return this.compositionTransaction.run(transaction, async () => {
        try {
          return await action();
        } finally {
          transaction.active = false;
        }
      });
    });
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
