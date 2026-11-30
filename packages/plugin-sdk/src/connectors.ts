import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type {
  ConnectorCatalogEntry,
  ConnectorCreateInput,
  ConnectorUpdateInput,
  ConnectorInstance,
  ConfigurationScope,
  ConnectorConfigurationProjection,
  McpServerConfig,
  McpConfigurationSnapshot,
} from "@yomni/contracts/connectors-entry";
export * from "@yomni/contracts/connectors-entry";

export class ConnectorsClient {
  constructor(
    private readonly handles: {
      readonly catalog?: ServiceHandle;
      readonly operations?: ServiceHandle;
      readonly oauth?: ServiceHandle;
      readonly configurations?: ServiceHandle;
      readonly configurationRead?: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  private handle(alias: keyof ConnectorsClient["handles"]) {
    const handle = this.handles[alias];
    if (!handle)
      throw new Error(
        "Enable a connectors provider and connect the declared service alias",
      );
    return handle;
  }
  private scoped(scope?: ConfigurationScope) {
    return {
      ...this.scope,
      ...(scope?.projectId ? { projectId: scope.projectId } : {}),
      ...(scope?.sessionId ? { sessionId: scope.sessionId } : {}),
    };
  }
  changes(signal?: AbortSignal) {
    return this.handle("catalog").subscribe("changed", {
      ...this.scope,
      ...(signal ? { signal } : {}),
    }) as AsyncIterableIterator<number>;
  }
  catalog(scope: ConfigurationScope = { projectId: null }) {
    return this.handle("catalog").call(
      "catalog",
      { scope },
      this.scoped(scope),
    ) as Promise<readonly ConnectorCatalogEntry[]>;
  }
  servers(scope: ConfigurationScope = { projectId: null }, managed = true) {
    return this.handle("catalog").call(
      "servers",
      { scope, managed },
      this.scoped(scope),
    ) as Promise<
      readonly import("@yomni/contracts/connectors-entry").McpServerStatus[]
    >;
  }
  list(scope: ConfigurationScope = { projectId: null }) {
    return this.handle("catalog").call(
      "list",
      { scope },
      this.scoped(scope),
    ) as Promise<readonly ConnectorInstance[]>;
  }
  configuration(id: string) {
    return this.handle("catalog").call(
      "configuration",
      { id },
      this.scope,
    ) as Promise<ConnectorConfigurationProjection>;
  }
  parseSource(source: string) {
    return this.handle("catalog").call(
      "parseSource",
      { source },
      this.scope,
    ) as Promise<readonly Omit<McpServerConfig, "id">[]>;
  }
  resolveSource(source: string, scope?: ServiceCallScope) {
    return this.handle("operations").call(
      "resolveSource",
      { source },
      { ...this.scope, ...scope },
    ) as Promise<{
      kind: "mcp";
      plans: readonly import("@yomni/contracts/connectors-entry").McpInstallPlan[];
    }>;
  }
  previewPlan(id: string, scope?: ServiceCallScope) {
    return this.handle("catalog").call(
      "previewPlan",
      { id },
      { ...this.scope, ...scope },
    ) as Promise<import("@yomni/contracts/connectors-entry").McpInstallPlan>;
  }
  installPlan(
    id: string,
    selectedScope: "global" | "project",
    scope?: ServiceCallScope,
  ) {
    return this.handle("operations").call(
      "installPlan",
      { id, scope: selectedScope },
      { ...this.scope, ...scope },
    ) as Promise<import("@yomni/contracts/connectors-entry").McpInstallResult>;
  }
  readConfiguration(id: string) {
    return (
      this.handles.configurationRead ?? this.handle("configurations")
    ).call("read", { id }, this.scope) as Promise<McpServerConfig>;
  }
  importConfigs(configurations: readonly Omit<McpServerConfig, "id">[]) {
    return this.handle("operations").call(
      "importConfigs",
      { configurations },
      this.scope,
    ) as Promise<readonly string[]>;
  }
  create(input: ConnectorCreateInput) {
    return this.handle("operations").call(
      "create",
      input,
      this.scope,
    ) as Promise<string>;
  }
  update(input: ConnectorUpdateInput) {
    return this.handle("operations")
      .call("update", input, this.scope)
      .then(() => {});
  }
  save(input: Omit<McpServerConfig, "id"> & { id?: string }) {
    return this.handle("operations").call(
      "save",
      input,
      this.scope,
    ) as Promise<string>;
  }
  connect(id: string, scope: ConfigurationScope = { projectId: null }) {
    return this.setEnabled(id, true, scope);
  }
  testConnection(id: string, scope: ConfigurationScope = { projectId: null }) {
    return this.handle("operations")
      .call("testConnection", { id, scope }, this.scoped(scope))
      .then(() => {});
  }
  disconnect(id: string, scope: ConfigurationScope = { projectId: null }) {
    return this.setEnabled(id, false, scope);
  }
  setEnabled(
    id: string,
    enabled: boolean | null,
    scope: ConfigurationScope = { projectId: null },
  ) {
    return this.handle("operations")
      .call("setEnabled", { id, enabled, scope }, this.scoped(scope))
      .then(() => {});
  }
  remove(id: string) {
    return this.handle("operations")
      .call("remove", { id }, this.scope)
      .then(() => {});
  }
  login(id: string, scope: ConfigurationScope = { projectId: null }) {
    return this.handle("oauth")
      .call("login", { id, scope }, this.scoped(scope))
      .then(() => {});
  }
  cancelLogin(id: string) {
    return this.handle("oauth")
      .call("cancelLogin", { id }, this.scope)
      .then(() => {});
  }
  logout(id: string) {
    return this.handle("oauth")
      .call("logout", { id }, this.scope)
      .then(() => {});
  }
  snapshot(
    scope: ConfigurationScope = { projectId: null },
    lifetime?: AbortSignal,
  ) {
    return this.handle("configurations").call(
      "snapshot",
      { scope, ...(lifetime ? { lifetime } : {}) },
      this.scoped(scope),
    ) as Promise<McpConfigurationSnapshot>;
  }
}

/** MCP settings and management consume the same owner without holding any transport or credential store. */
export class McpClient {
  readonly supportsScopedConfiguration = true;
  private readonly client: ConnectorsClient;
  constructor(...input: ConstructorParameters<typeof ConnectorsClient>) {
    this.client = new ConnectorsClient(...input);
  }
  list(scope: ConfigurationScope = { projectId: null }) {
    return this.client.servers(scope);
  }
  listCustom(scope: ConfigurationScope = { projectId: null }) {
    return this.client.servers(scope, false);
  }
  listForTools(scope: ConfigurationScope = { projectId: null }) {
    return this.client.servers(scope);
  }
  save(input: Omit<McpServerConfig, "id"> & { id?: string }) {
    return this.client.save(input);
  }
  parseSource(source: string) {
    return this.client.parseSource(source);
  }
  resolveSource(source: string, scope?: ServiceCallScope) {
    return this.client.resolveSource(source, scope);
  }
  previewPlan(id: string, scope?: ServiceCallScope) {
    return this.client.previewPlan(id, scope);
  }
  installPlan(
    id: string,
    selectedScope: "global" | "project",
    scope?: ServiceCallScope,
  ) {
    return this.client.installPlan(id, selectedScope, scope);
  }
  importConfigs(configurations: readonly Omit<McpServerConfig, "id">[]) {
    return this.client.importConfigs(configurations);
  }
  connect(id: string, scope?: ConfigurationScope) {
    return this.client.connect(id, scope);
  }
  testConnection(id: string, scope?: ConfigurationScope) {
    return this.client.testConnection(id, scope);
  }
  disconnect(id: string, scope?: ConfigurationScope) {
    return this.client.disconnect(id, scope);
  }
  setEnabled(id: string, enabled: boolean | null, scope?: ConfigurationScope) {
    return this.client.setEnabled(id, enabled, scope);
  }
  login(id: string, scope?: ConfigurationScope) {
    return this.client.login(id, scope);
  }
  cancelLogin(id: string) {
    return this.client.cancelLogin(id);
  }
  logout(id: string) {
    return this.client.logout(id);
  }
  remove(id: string) {
    return this.client.remove(id);
  }
  readConfiguration(id: string) {
    return this.client.readConfiguration(id);
  }
}
