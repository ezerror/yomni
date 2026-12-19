import {
  UI_DESCRIPTOR_KIND,
  uiPositionKind,
  type PluginUiDescriptor,
} from "@yomni/contracts";
import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  PluginCatalogOperations,
  PluginConfigurationOperations,
  PluginAssetOperations,
  PluginManagementOperations,
  PluginCatalogChange,
  PlatformInteractionOperations,
  PlatformTaskOperations,
} from "@yomni/contracts/plugin-catalog";
export * from "@yomni/contracts/plugin-catalog";
type Operation = { input: unknown; output: unknown };
type Input<T> = T extends Operation ? T["input"] : never;
type Output<T> = T extends Operation ? T["output"] : never;
/** Domain clients use ordinary clone service handles. A missing optional group never grants fallback access. */
export class PluginCatalogClient {
  constructor(
    private readonly handles: {
      catalog: ServiceHandle;
      configuration?: ServiceHandle;
      management?: ServiceHandle;
      assets?: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new PluginCatalogClient(this.handles, scope);
  }
  private invoke<T>(
    group: keyof PluginCatalogClient["handles"],
    operation: string,
    input: unknown,
  ): Promise<T> {
    const handle = this.handles[group];
    if (!handle)
      throw new Error(
        "Enable the plugin platform service and grant its operation permission before continuing",
      );
    return handle.call(operation, input, this.scope) as Promise<T>;
  }
  defaultProviders(
    input: Input<PluginCatalogOperations["defaultProviders"]> = {},
  ): Promise<Output<PluginCatalogOperations["defaultProviders"]>> {
    return this.invoke("catalog", "defaultProviders", input);
  }
  providerApprovals(
    input: Input<PluginCatalogOperations["providerApprovals"]> = {},
  ): Promise<Output<PluginCatalogOperations["providerApprovals"]>> {
    return this.invoke("catalog", "providerApprovals", input);
  }
  fileAccessList(
    input: Input<PluginCatalogOperations["fileAccessList"]>,
  ): Promise<Output<PluginCatalogOperations["fileAccessList"]>> {
    return this.invoke("catalog", "fileAccessList", input);
  }
  setDefaultProvider(
    input: Input<PluginManagementOperations["setDefaultProvider"]>,
  ): Promise<Output<PluginManagementOperations["setDefaultProvider"]>> {
    return this.invoke("management", "setDefaultProvider", input);
  }
  revokeProviderApproval(
    input: Input<PluginManagementOperations["revokeProviderApproval"]>,
  ): Promise<Output<PluginManagementOperations["revokeProviderApproval"]>> {
    return this.invoke("management", "revokeProviderApproval", input);
  }
  chooseFileAccess(
    input: Input<PluginManagementOperations["chooseFileAccess"]>,
  ): Promise<Output<PluginManagementOperations["chooseFileAccess"]>> {
    return this.invoke("management", "chooseFileAccess", input);
  }
  removeFileAccess(
    input: Input<PluginManagementOperations["removeFileAccess"]>,
  ): Promise<Output<PluginManagementOperations["removeFileAccess"]>> {
    return this.invoke("management", "removeFileAccess", input);
  }
  changes(): AsyncIterableIterator<PluginCatalogChange> {
    return this.handles.catalog.subscribe(
      "changed",
      this.scope,
    ) as AsyncIterableIterator<PluginCatalogChange>;
  }
  async presentation(): Promise<Output<PluginCatalogOperations["presentation"]>> {
    try {
      return await this.invoke("catalog", "presentation", {});
    } catch (error) {
      // Only an older version of the service lacks this method. Never
      // reinterpret a denied or cancelled read as an invitation to retry.
      if ((error as { code?: string } | null)?.code !== "METHOD") throw error;
      const [{ plugins }, ui] = await Promise.all([this.list(), this.uiDirectory()]);
      return {
        plugins: plugins.map(({ manifest: { id, name, locales }, toolDefinitions }) => ({
          manifest: { id, name, ...(locales ? { locales } : {}) },
          toolDefinitions,
        })),
        ui,
      };
    }
  }
  async select(
    input: Input<PluginCatalogOperations["select"]>,
  ): Promise<Output<PluginCatalogOperations["select"]>> {
    try {
      return await this.invoke("catalog", "select", input);
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "METHOD") throw error;
      // The old catalog still enforces the same scoped read permission.
      const { plugins } = await this.list();
      return {
        plugins: plugins.filter(({ manifest }) => "id" in input
          ? manifest.id === input.id
          : !!manifest[input.declares]),
      };
    }
  }
  list(
    input: Input<PluginCatalogOperations["list"]> = {},
  ): Promise<Output<PluginCatalogOperations["list"]>> {
    return this.invoke("catalog", "list", input);
  }
  development(): Promise<Output<PluginCatalogOperations["development"]>> {
    return this.invoke("catalog", "development", {});
  }
  ui(
    input: Input<PluginCatalogOperations["ui"]> = {},
  ): Promise<Output<PluginCatalogOperations["ui"]>> {
    return this.uiDirectory();
  }
  slotCatalog(
    kind: import("@yomni/contracts").PluginKindRef,
  ): Promise<import("@yomni/contracts").PluginSlotCatalogSnapshot> {
    return this.invoke("catalog", "slotCatalog", { kind });
  }
  async uiSlotDirectory(
    slot: string,
    version = 1,
  ): Promise<readonly PluginUiDescriptor[]> {
    const snapshot = await this.invoke<
      import("@yomni/contracts").PluginSlotCatalogSnapshot
    >("catalog", "slotCatalog", { slot, version });
    return snapshot.contributions.flatMap((item) => {
      const descriptor = item.content.descriptor as
        | PluginUiDescriptor
        | undefined;
      return descriptor && item.content.renderer === item.id
        ? [{ ...descriptor, owner: item.owner }]
        : [];
    });
  }
  /** Legacy descriptors and mounted positions read the same SlotRegistry directory. */
  async uiDirectory(
    position?: PluginUiDescriptor["slot"],
  ): Promise<readonly PluginUiDescriptor[]> {
    const snapshot = await this.slotCatalog(
      position ? uiPositionKind(position) : UI_DESCRIPTOR_KIND,
    );
    return snapshot.contributions.map((item) => ({
      ...(item.content.descriptor as unknown as PluginUiDescriptor),
      owner: item.owner,
    }));
  }
  settings(
    input: Input<PluginCatalogOperations["settings"]> = {},
  ): Promise<Output<PluginCatalogOperations["settings"]>> {
    return this.invoke("catalog", "settings", input);
  }
  commands(
    input: Input<PluginCatalogOperations["commands"]> = {},
  ): Promise<Output<PluginCatalogOperations["commands"]>> {
    return this.invoke("catalog", "commands", input);
  }
  translations(
    input: Input<PluginCatalogOperations["translations"]> = {},
  ): Promise<Output<PluginCatalogOperations["translations"]>> {
    return this.invoke("catalog", "translations", input);
  }
  config(
    input: Input<PluginConfigurationOperations["read"]>,
  ): Promise<Output<PluginConfigurationOperations["read"]>> {
    return this.invoke("configuration", "read", input);
  }
  saveConfig(
    input: Input<PluginConfigurationOperations["save"]>,
  ): Promise<Output<PluginConfigurationOperations["save"]>> {
    return this.invoke("configuration", "save", input);
  }
  frontendModule(
    input: Input<PluginAssetOperations["frontendModule"]>,
  ): Promise<Output<PluginAssetOperations["frontendModule"]>> {
    return this.invoke("assets", "frontendModule", input);
  }
  frontendAsset(
    input: Input<PluginAssetOperations["frontendAsset"]>,
  ): Promise<Output<PluginAssetOperations["frontendAsset"]>> {
    return this.invoke("assets", "frontendAsset", input);
  }
  hostRenderer(
    input: Input<PluginAssetOperations["hostRenderer"]>,
  ): Promise<Output<PluginAssetOperations["hostRenderer"]>> {
    return this.invoke("assets", "hostRenderer", input);
  }
  hostRendererAsset(
    input: Input<PluginAssetOperations["hostRendererAsset"]>,
  ): Promise<Output<PluginAssetOperations["hostRendererAsset"]>> {
    return this.invoke("assets", "hostRendererAsset", input);
  }
  themeBackground(
    input: Input<PluginAssetOperations["themeBackground"]>,
  ): Promise<Output<PluginAssetOperations["themeBackground"]>> {
    return this.invoke("assets", "themeBackground", input);
  }
  hostInjection(
    input: Input<PluginAssetOperations["hostInjection"]>,
  ): Promise<Output<PluginAssetOperations["hostInjection"]>> {
    return this.invoke("assets", "hostInjection", input);
  }
  prepareEnable(
    input: Input<PluginManagementOperations["prepareEnable"]>,
  ): Promise<Output<PluginManagementOperations["prepareEnable"]>> {
    return this.invoke("management", "prepareEnable", input);
  }
  setEnabled(
    input: Input<PluginManagementOperations["setEnabled"]>,
  ): Promise<Output<PluginManagementOperations["setEnabled"]>> {
    return this.invoke("management", "setEnabled", input);
  }
  importDirectory(
    input: Input<PluginManagementOperations["importDirectory"]> = {},
  ): Promise<Output<PluginManagementOperations["importDirectory"]>> {
    return this.invoke("management", "importDirectory", input);
  }
  remove(
    input: Input<PluginManagementOperations["remove"]>,
  ): Promise<Output<PluginManagementOperations["remove"]>> {
    return this.invoke("management", "remove", input);
  }
  reimportChangedId(
    input: Input<PluginManagementOperations["reimportChangedId"]>,
  ): Promise<Output<PluginManagementOperations["reimportChangedId"]>> {
    return this.invoke("management", "reimportChangedId", input);
  }
  marketSnapshot(
    input: Input<PluginManagementOperations["marketSnapshot"]> = {},
  ): Promise<Output<PluginManagementOperations["marketSnapshot"]>> {
    return this.invoke("management", "marketSnapshot", input);
  }
  installationProgress(
    input: Input<PluginManagementOperations["installationProgress"]> = {},
  ): Promise<Output<PluginManagementOperations["installationProgress"]>> {
    return this.invoke("management", "installationProgress", input);
  }
  packagePreparation(
    input: Input<PluginManagementOperations["packagePreparation"]> = {},
  ): Promise<Output<PluginManagementOperations["packagePreparation"]>> {
    return this.invoke("management", "packagePreparation", input);
  }
  cancelPackagePreparation(
    input: Input<PluginManagementOperations["cancelPackagePreparation"]> = {},
  ): Promise<Output<PluginManagementOperations["cancelPackagePreparation"]>> {
    return this.invoke("management", "cancelPackagePreparation", input);
  }
  configureMarket(
    input: Input<PluginManagementOperations["configureMarket"]>,
  ): Promise<Output<PluginManagementOperations["configureMarket"]>> {
    return this.invoke("management", "configureMarket", input);
  }
  addPackage(
    input: Input<PluginManagementOperations["addPackage"]>,
  ): Promise<Output<PluginManagementOperations["addPackage"]>> {
    return this.invoke("management", "addPackage", input);
  }
  planInstall(
    input: Input<PluginManagementOperations["planInstall"]>,
  ): Promise<Output<PluginManagementOperations["planInstall"]>> {
    return this.invoke("management", "planInstall", input);
  }
  confirmInstall(
    input: Input<PluginManagementOperations["confirmInstall"]>,
  ): Promise<Output<PluginManagementOperations["confirmInstall"]>> {
    return this.invoke("management", "confirmInstall", input);
  }
  discardInstallPlan(
    input: Input<PluginManagementOperations["discardInstallPlan"]>,
  ): Promise<Output<PluginManagementOperations["discardInstallPlan"]>> {
    return this.invoke("management", "discardInstallPlan", input);
  }
  checkUpdates(
    input: Input<PluginManagementOperations["checkUpdates"]> = {},
  ): Promise<Output<PluginManagementOperations["checkUpdates"]>> {
    return this.invoke("management", "checkUpdates", input);
  }
  cancelPending(
    input: Input<PluginManagementOperations["cancelPending"]> = {},
  ): Promise<Output<PluginManagementOperations["cancelPending"]>> {
    return this.invoke("management", "cancelPending", input);
  }
  applyPendingNow(
    input: Input<PluginManagementOperations["applyPendingNow"]> = {},
  ): Promise<Output<PluginManagementOperations["applyPendingNow"]>> {
    return this.invoke("management", "applyPendingNow", input);
  }
  importPackage(
    input: Input<PluginManagementOperations["importPackage"]> = {},
  ): Promise<Output<PluginManagementOperations["importPackage"]>> {
    return this.invoke("management", "importPackage", input);
  }
  rollback(
    input: Input<PluginManagementOperations["rollback"]>,
  ): Promise<Output<PluginManagementOperations["rollback"]>> {
    return this.invoke("management", "rollback", input);
  }
  versions(
    input: Input<PluginManagementOperations["versions"]>,
  ): Promise<Output<PluginManagementOperations["versions"]>> {
    return this.invoke("management", "versions", input);
  }
  prepareRevision(
    input: Input<PluginManagementOperations["prepareRevision"]>,
  ): Promise<Output<PluginManagementOperations["prepareRevision"]>> {
    return this.invoke("management", "prepareRevision", input);
  }
  revisions(
    input: Input<PluginManagementOperations["revisions"]>,
  ): Promise<Output<PluginManagementOperations["revisions"]>> {
    return this.invoke("management", "revisions", input);
  }
  installRevision(
    input: Input<PluginManagementOperations["installRevision"]>,
  ): Promise<Output<PluginManagementOperations["installRevision"]>> {
    return this.invoke("management", "installRevision", input);
  }
  readRevision(
    input: Input<PluginManagementOperations["readRevision"]>,
  ): Promise<Output<PluginManagementOperations["readRevision"]>> {
    return this.invoke("management", "readRevision", input);
  }
  deployRevision(
    input: Input<PluginManagementOperations["deployRevision"]>,
  ): Promise<Output<PluginManagementOperations["deployRevision"]>> {
    return this.invoke("management", "deployRevision", input);
  }
  replaceRevision(
    input: Input<PluginManagementOperations["replaceRevision"]>,
  ): Promise<Output<PluginManagementOperations["replaceRevision"]>> {
    return this.invoke("management", "replaceRevision", input);
  }
  previewRevision(
    input: Input<PluginManagementOperations["previewRevision"]>,
  ): Promise<Output<PluginManagementOperations["previewRevision"]>> {
    return this.invoke("management", "previewRevision", input);
  }
  revisionPreviews(
    input: Input<PluginManagementOperations["revisionPreviews"]>,
  ): Promise<Output<PluginManagementOperations["revisionPreviews"]>> {
    return this.invoke("management", "revisionPreviews", input);
  }
}

/** Presentation of existing platform interactions and task state; never a task executor or new interaction store. */
export class PlatformPresentationClient {
  constructor(
    private readonly handles: {
      interactions: ServiceHandle;
      tasks: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new PlatformPresentationClient(this.handles, scope);
  }
  private invoke<T>(
    group: keyof PlatformPresentationClient["handles"],
    operation: string,
    input: unknown,
  ): Promise<T> {
    return this.handles[group].call(operation, input, this.scope) as Promise<T>;
  }
  changes(): AsyncIterableIterator<void> {
    return this.handles.interactions.subscribe(
      "changed",
      this.scope,
    ) as AsyncIterableIterator<void>;
  }
  taskChanges(): AsyncIterableIterator<void> {
    return this.handles.tasks.subscribe(
      "changed",
      this.scope,
    ) as AsyncIterableIterator<void>;
  }
  list(
    input: Input<PlatformInteractionOperations["list"]> = {},
  ): Promise<Output<PlatformInteractionOperations["list"]>> {
    return this.invoke("interactions", "list", input);
  }
  respond(
    input: Input<PlatformInteractionOperations["respond"]>,
  ): Promise<Output<PlatformInteractionOperations["respond"]>> {
    return this.invoke("interactions", "respond", input);
  }
  action(
    input: Input<PlatformInteractionOperations["action"]>,
  ): Promise<Output<PlatformInteractionOperations["action"]>> {
    return this.invoke("interactions", "action", input);
  }
  tasks(
    input: Input<PlatformTaskOperations["list"]> = {},
  ): Promise<Output<PlatformTaskOperations["list"]>> {
    return this.invoke("tasks", "list", input);
  }
  taskResult(
    input: Input<PlatformTaskOperations["result"]>,
  ): Promise<Output<PlatformTaskOperations["result"]>> {
    return this.invoke("tasks", "result", input);
  }
  cancelTask(
    input: Input<PlatformTaskOperations["cancel"]>,
  ): Promise<Output<PlatformTaskOperations["cancel"]>> {
    return this.invoke("tasks", "cancel", input);
  }
  dismissTask(
    input: Input<PlatformTaskOperations["dismiss"]>,
  ): Promise<Output<PlatformTaskOperations["dismiss"]>> {
    return this.invoke("tasks", "dismiss", input);
  }
}
