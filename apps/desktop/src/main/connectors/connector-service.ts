import { randomUUID } from "node:crypto";
import type {
  ConfigurationScope,
  ConnectorCatalogEntry,
  ConnectorCreateInput,
  ConnectorInstance,
  ConnectorUpdateInput,
  McpServerConfig,
  PluginManifest,
} from "@anypal/contracts";
import type { ToolRegistry } from "@anypal/agent-host";
import type { PluginConfigStore } from "../plugins/plugin-config-store";
import type { McpService } from "../mcp/mcp-service";
import { validateMcpConfig } from "../mcp/mcp-config";
import { HostError } from "../infrastructure/host-error";
import { builtinConnectors } from "./connector-catalog";
import { ConnectorStore, type ConnectorRecord } from "./connector-store";

interface PluginCatalog {
  source(
    id: string,
  ): { manifest: PluginManifest; granted: boolean } | undefined;
  sources(): readonly {
    manifest: PluginManifest;
    granted: boolean;
    active: boolean;
  }[];
  available(id: string, scope: ConfigurationScope): boolean;
}
const globalScope: ConfigurationScope = { projectId: null };
const nativeId = (id: string) => `native:${id}`;

/** Host catalog and account lifecycle. Execution remains in the existing tool/MCP adapters. */
export class ConnectorService {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly store: ConnectorStore,
    private readonly mcp: McpService,
    private readonly configuration: PluginConfigStore,
    private readonly registry: ToolRegistry,
    private readonly plugins: PluginCatalog,
  ) {
    mcp.externalConfigurations = () => this.mcpConfigurations();
    registry.addAvailabilityFilter((tool, context) => {
      const scope = {
        projectId: context?.projectId ?? null,
        ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
      };
      const record = this.store.get(tool.ownerPluginId);
      if (record) return this.available(record.definitionId, scope);
      const source = this.plugins.source(tool.ownerPluginId);
      if (
        !source?.manifest.tools?.some(
          (entry) => entry.id === tool.contribution.definition.id,
        )
      )
        return true;
      const group = source.manifest.connectors?.find(
        (entry) =>
          entry.connection.type === "native" &&
          entry.connection.toolIds.includes(tool.contribution.definition.id),
      );
      const id = `${source.manifest.id}:${group?.id ?? "$tools"}`;
      return (
        source.granted &&
        this.plugins.available(source.manifest.id, scope) &&
        this.configuration.setting(
          "mcp",
          nativeId(id),
          scope.projectId,
          scope.sessionId,
        ).enabled
      );
    });
  }
  initialize() {
    return this.store.initialize();
  }

  catalog(
    scope: ConfigurationScope = globalScope,
  ): readonly ConnectorCatalogEntry[] {
    const entries: ConnectorCatalogEntry[] = builtinConnectors.map(
      (definition) => ({
        ...definition,
        id: `builtin:${definition.id}`,
        source: { kind: "builtin" },
        available: true,
      }),
    );
    for (const { manifest, granted } of this.plugins.sources()) {
      if (manifest.kind === "skill") continue;
      const source = {
        kind: "plugin" as const,
        pluginId: manifest.id,
        name: manifest.name,
      };
      const available = granted && this.plugins.available(manifest.id, scope);
      const grouped = new Set<string>();
      for (const definition of manifest.connectors ?? []) {
        entries.push({
          ...definition,
          id: `${manifest.id}:${definition.id}`,
          source,
          available,
        });
        if (definition.connection.type === "native")
          for (const id of definition.connection.toolIds) grouped.add(id);
      }
      const remaining = (manifest.tools ?? []).filter(
        (tool) => !grouped.has(tool.id),
      );
      if (remaining.length)
        entries.push({
          id: `${manifest.id}:$tools`,
          name: manifest.name,
          description: manifest.description ?? "",
          ...(manifest.icon ? { icon: manifest.icon } : {}),
          ...(manifest.locales ? { locales: manifest.locales } : {}),
          source,
          available,
          connection: {
            type: "native",
            toolIds: remaining.map((tool) => tool.id),
          },
        });
    }
    return entries;
  }
  private available(id: string, scope: ConfigurationScope) {
    if (id.startsWith("builtin:"))
      return builtinConnectors.some((entry) => `builtin:${entry.id}` === id);
    const separator = id.lastIndexOf(":");
    const source = this.plugins.source(id.slice(0, separator));
    if (!source?.granted || !this.plugins.available(source.manifest.id, scope))
      return false;
    const local = id.slice(source.manifest.id.length + 1);
    return local === "$tools"
      ? !!source.manifest.tools?.length
      : !!source.manifest.connectors?.some((entry) => entry.id === local);
  }
  /** For external agent adapters only; never expose resolved credentials through renderer IPC. */
  async runtimeMcpServers(scope: ConfigurationScope) {
    return (await this.mcp.list(scope)).filter((server) => {
      if (!server.enabled) return false;
      const record = this.store.get(server.id);
      return !record || this.available(record.definitionId, scope);
    });
  }
  private definition(id: string, scope = globalScope) {
    const definition = this.catalog(scope).find((entry) => entry.id === id);
    if (!definition)
      throw new HostError(
        "NOT_FOUND",
        "connectors",
        "连接器定义不存在，请重新加载目录。",
        false,
      );
    return definition;
  }
  private values(
    definition: ConnectorCatalogEntry,
    input: Readonly<Record<string, string | null>>,
    previous: Record<string, string> = {},
  ) {
    const fields = definition.fields ?? [];
    const values = { ...previous };
    for (const [key, value] of Object.entries(input)) {
      if (!fields.some((field) => field.id === key))
        throw new Error("Unknown connector field");
      if (value === null) delete values[key];
      else {
        if (value.length > 16000 || /[\r\n\x00]/.test(value))
          throw new HostError(
            "INVALID_STATE",
            "connectors",
            "凭据格式无效，请检查后重试。",
            false,
          );
        values[key] = value.trim();
      }
    }
    for (const field of fields)
      if (field.required && !values[field.id])
        throw new HostError(
          "INVALID_STATE",
          "connectors",
          "请填写连接器所需的凭据。",
          false,
        );
    for (const field of fields)
      if (field.target.type === "url" && values[field.id])
        validateMcpConfig({
          name: "Connector",
          transport: "http",
          url: values[field.id],
        });
    return Object.fromEntries(
      fields.flatMap((field) =>
        values[field.id] ? [[field.id, values[field.id]!]] : [],
      ),
    );
  }
  private buildConfig(
    record: ConnectorRecord,
    definition: ConnectorCatalogEntry,
  ): McpServerConfig {
    if (definition.connection.type !== "mcp")
      throw new Error("MCP definition required");
    const config = structuredClone(definition.connection.config);
    const headers = { ...config.headers },
      env = { ...config.env };
    const values = this.store.values(record);
    // URL replacement precedes query binding, independent of field declaration order.
    for (const field of definition.fields ?? []) {
      if (field.target.type === "url" && values[field.id])
        Object.assign(config, { url: values[field.id] });
    }
    for (const field of definition.fields ?? []) {
      if (!values[field.id]) continue;
      if (field.target.type === "url") continue;
      if (field.target.type === "query") {
        const url = new URL(config.url!);
        url.searchParams.set(
          field.target.name,
          (field.target.prefix ?? "") + values[field.id],
        );
        Object.assign(config, { url: url.href });
        continue;
      }
      const target = field.target.type === "header" ? headers : env;
      target[field.target.name] =
        (field.target.prefix ?? "") + values[field.id];
    }
    const stdio =
      config.transport === "stdio" || (!config.transport && !!config.command);
    return {
      ...validateMcpConfig({
        ...config,
        ...(stdio ? { env } : { headers }),
        name: record.name,
      }),
      id: record.id,
    };
  }
  private mcpConfigurations(): readonly McpServerConfig[] {
    const catalog = this.catalog();
    const sources = this.plugins.sources();
    return this.store.list().flatMap((record) => {
      const definition = catalog.find(
        (entry) => entry.id === record.definitionId,
      );
      if (!definition || definition.connection.type !== "mcp") return [];
      if (
        definition.source.kind === "plugin" &&
        !sources.some(
          (source) =>
            source.manifest.id ===
              (definition.source.kind === "plugin"
                ? definition.source.pluginId
                : "") &&
            source.granted &&
            source.active,
        )
      )
        return [];
      try {
        return [this.buildConfig(record, definition)];
      } catch {
        return [];
      }
    });
  }
  async list(
    scope: ConfigurationScope = globalScope,
  ): Promise<readonly ConnectorInstance[]> {
    await this.configuration.refresh(scope.projectId, scope.sessionId);
    const catalog = this.catalog(scope);
    const servers = await this.mcp.list(scope);
    const instances: ConnectorInstance[] = servers
      .filter((server) => !server.id.startsWith("connector:"))
      .map((server) => ({
        id: server.id,
        name: server.name,
        description: "",
        source: { kind: "custom" },
        connectionType: "mcp",
        enabled: server.enabled ?? false,
        state: server.state,
        ...(server.authState ? { authState: server.authState } : {}),
        ...(server.enabledSource
          ? { enabledSource: server.enabledSource }
          : {}),
        projectOverride: server.projectOverride ?? null,
        tools: server.tools,
        configuredFields: [],
        fieldValues: {},
        removable: true,
      }));
    for (const record of this.store.list()) {
      const definition = catalog.find(
        (entry) => entry.id === record.definitionId,
      );
      const server = servers.find((entry) => entry.id === record.id);
      const setting = this.configuration.setting(
        "mcp",
        record.id,
        scope.projectId,
        scope.sessionId,
        false,
      );
      let values: Record<string, string> = {};
      let readable = true;
      try {
        values = this.store.values(record);
      } catch {
        readable = false;
      }
      instances.push({
        id: record.id,
        definitionId: record.definitionId,
        name: record.name,
        description: definition?.description ?? "",
        source: definition?.source ?? record.source,
        ...(definition?.icon ? { icon: definition.icon } : {}),
        connectionType: "mcp",
        enabled: setting.enabled,
        enabledSource: setting.source,
        projectOverride: setting.override,
        state: !definition?.available
          ? "unavailable"
          : !readable
            ? "error"
            : (server?.state ?? "disconnected"),
        ...(server?.authState ? { authState: server.authState } : {}),
        tools: server?.tools ?? [],
        configuredFields: Object.keys(values),
        fieldValues: Object.fromEntries(
          (definition?.fields ?? [])
            .filter((field) => !field.secret && values[field.id])
            .map((field) => [field.id, values[field.id]!]),
        ),
        removable: true,
      });
    }
    for (const definition of catalog) {
      if (definition.connection.type !== "native") continue;
      const id = nativeId(definition.id);
      const setting = this.configuration.setting(
        "mcp",
        id,
        scope.projectId,
        scope.sessionId,
      );
      instances.push({
        id,
        definitionId: definition.id,
        name: definition.name,
        description: definition.description,
        ...(definition.icon ? { icon: definition.icon } : {}),
        source: definition.source,
        connectionType: "native",
        enabled: setting.enabled,
        enabledSource: setting.source,
        projectOverride: setting.override,
        state: !definition.available
          ? "unavailable"
          : setting.enabled
            ? "connected"
            : "disconnected",
        tools: definition.connection.toolIds,
        configuredFields: [],
        fieldValues: {},
        removable: false,
      });
    }
    return instances;
  }
  create(input: ConnectorCreateInput): Promise<string> {
    return this.serialize(async () => {
      const definition = this.definition(input.definitionId);
      if (definition.connection.type !== "mcp")
        throw new Error("Native connectors are supplied by their plugin");
      const existingNames = new Set(
        this.store
          .list()
          .filter((row) => row.definitionId === definition.id)
          .map((row) => row.name),
      );
      const requestedName = input.name.trim();
      let name = requestedName;
      for (let number = 2; existingNames.has(name); number++)
        name = `${requestedName.slice(0, 190)} (${number})`;
      const record = {
        id: `connector:${randomUUID()}`,
        definitionId: definition.id,
        name,
        source: definition.source,
      };
      await this.store.save(
        record,
        this.values(definition, input.values ?? {}),
      );
      return record.id;
    });
  }
  update(input: ConnectorUpdateInput) {
    return this.serialize(async () => {
      const record = this.store.get(input.id);
      if (!record) throw new Error("Connector instance not found");
      const definition = this.definition(record.definitionId);
      const values = this.values(
        definition,
        input.values ?? {},
        this.store.values(record),
      );
      await this.store.save({ ...record, name: input.name.trim() }, values);
      await this.mcp.refreshConfiguration();
    });
  }
  private assertAvailable(id: string, scope: ConfigurationScope) {
    const definitionId = id.startsWith("native:")
      ? id.slice(7)
      : this.store.get(id)?.definitionId;
    if (definitionId && !this.available(definitionId, scope))
      throw new HostError(
        "CONNECTION_FAILED",
        "connectors",
        "连接器暂不可用，请先启用并授权来源插件。",
        false,
      );
    if (id.startsWith("connector:") && !definitionId)
      throw new Error("Connector instance not found");
  }
  async connect(id: string, scope = globalScope) {
    this.assertAvailable(id, scope);
    if (id.startsWith("native:"))
      return this.configuration.setEnabled(
        "mcp",
        id,
        true,
        scope.projectId,
        scope.sessionId,
      );
    return this.mcp.connect(id, scope);
  }
  async disconnect(id: string, scope = globalScope) {
    if (id.startsWith("native:"))
      return this.configuration.setEnabled(
        "mcp",
        id,
        false,
        scope.projectId,
        scope.sessionId,
      );
    return this.mcp.disconnect(id, scope);
  }
  async setEnabled(id: string, enabled: boolean | null, scope = globalScope) {
    if (enabled === true) return this.connect(id, scope);
    if (enabled === false) return this.disconnect(id, scope);
    if (id.startsWith("native:"))
      return this.configuration.setEnabled(
        "mcp",
        id,
        null,
        scope.projectId,
        scope.sessionId,
      );
    return this.mcp.setEnabled(id, null, scope);
  }
  async login(id: string, scope = globalScope) {
    this.assertAvailable(id, scope);
    return this.mcp.login(id, scope);
  }
  cancelLogin(id: string) {
    this.mcp.cancelLogin(id);
  }
  logout(id: string) {
    return this.mcp.logout(id);
  }
  remove(id: string) {
    return this.serialize(async () => {
      if (id.startsWith("native:"))
        throw new Error("Disable the native connector or remove its plugin");
      await this.mcp.remove(id);
      await this.store.remove(id);
    });
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }
}
