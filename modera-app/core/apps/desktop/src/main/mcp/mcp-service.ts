import { randomUUID } from "node:crypto";
import type {
  McpServerConfig,
  McpServerStatus,
  ConfigurationScope,
} from "@modera/contracts";
import type { PluginConfigStore } from "../plugins/plugin-config-store";
import { editCompositionLayer } from "../plugins/composition-store";
import type { ToolRegistry } from "@modera/agent-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { McpConnection } from "./mcp-connection";
import { McpConnectionLease } from "./mcp-connection-lease";
import { HostError, hostError } from "../infrastructure/host-error";

/** Configuration/lifecycle facade. The kernel only sees registered tools, never MCP. */
export class McpService {
  get supportsScopedConfiguration() {
    return !!this.configuration;
  }
  private readonly connections = new Map<string, McpConnection>();
  private readonly leases = new Map<string, McpConnectionLease>();
  private readonly states = new Map<string, McpServerStatus>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly managedIds = new Set<string>();
  constructor(
    private readonly path: string,
    private readonly registry: ToolRegistry,
    private readonly configuration?: PluginConfigStore,
  ) {
    if (configuration)
      registry.addAvailabilityFilter(
        (tool, context) =>
          !this.managedIds.has(tool.ownerPluginId) ||
          configuration.setting(
            "mcp",
            tool.ownerPluginId,
            context?.projectId ?? null,
            context?.sessionId,
            false,
          ).enabled,
      );
  }
  async initialize(): Promise<void> {
    if (this.configuration) {
      const config = this.configuration;
      await config.refresh(null);
      if (config.layers(null).some((layer) => layer.error)) return;
      const legacy = await readJson<McpServerConfig[]>(this.path, []);
      if (
        legacy.length &&
        !config
          .layers(null)
          .some((layer) => layer.document?.migrations?.mcpConnections)
      ) {
        await editCompositionLayer(config.file, (document) => {
          for (const server of legacy) {
            const keys = ["profiles", config.profile, "mcp", server.id];
            if (!document.hasIn(keys))
              document.setIn(keys, {
                name: server.name,
                url: server.url,
                enabled: server.enabled ?? false,
              });
          }
          document.setIn(["migrations", "mcpConnections"], true);
        });
        await config.refresh(null);
      }
    }
    const configs = await this.readConfigs();
    await Promise.allSettled(
      configs
        .filter((config) => this.wanted(config))
        .map((config) => this.connect(config.id, undefined, false)),
    );
  }
  async list(
    scope: ConfigurationScope = { projectId: null },
  ): Promise<readonly McpServerStatus[]> {
    if (this.configuration)
      await this.configuration.refresh(scope.projectId, scope.sessionId);
    const configs = await this.readConfigs();
    return configs.map((config) => ({
      ...(this.states.get(config.id) ?? {
        ...config,
        state: "disconnected",
        tools: [],
      }),
      ...(this.configuration
        ? {
            enabled: this.configuration.setting(
              "mcp",
              config.id,
              scope.projectId,
              scope.sessionId,
              false,
            ).enabled,
            enabledSource: this.configuration.setting(
              "mcp",
              config.id,
              scope.projectId,
              scope.sessionId,
              false,
            ).source,
            projectOverride: this.configuration.setting(
              "mcp",
              config.id,
              scope.projectId,
              scope.sessionId,
              false,
            ).override,
          }
        : {}),
    }));
  }
  save(input: Omit<McpServerConfig, "id"> & { id?: string }): Promise<void> {
    return this.serialize(async () => {
      if (this.configuration) {
        const config = this.configuration;
        const id = input.id ?? randomUUID();
        await config.refresh(null);
        await editCompositionLayer(config.file, (document) => {
          const keys = ["profiles", config.profile, "mcp", id];
          document.setIn([...keys, "name"], input.name);
          document.setIn([...keys, "url"], input.url);
          if (input.enabled !== undefined)
            document.setIn([...keys, "enabled"], input.enabled);
          else if (!input.id) document.setIn([...keys, "enabled"], false);
        });
        await this.stop(id);
        await config.refresh(null);
        return;
      }
      const configs = await this.readConfigs();
      const id = input.id ?? randomUUID();
      await this.stop(id);
      await this.writeConfigs([
        ...configs.filter((item) => item.id !== id),
        { ...input, id },
      ]);
    });
  }
  connect(
    id: string,
    scope: ConfigurationScope = { projectId: null },
    persistEnabled = true,
  ): Promise<void> {
    return this.serialize(async () => {
      if (this.configuration)
        await this.configuration.refresh(scope.projectId, scope.sessionId);
      const config = (await this.readConfigs()).find((item) => item.id === id);
      if (!config)
        throw new HostError("NOT_FOUND", "mcp", "MCP 配置不存在", false);
      if (this.states.get(id)?.state === "connected") {
        if (persistEnabled && this.configuration)
          await this.configuration.setEnabled(
            "mcp",
            id,
            true,
            scope.projectId,
            scope.sessionId,
          );
        return;
      }
      await this.stop(id);
      const connection = new McpConnection(config, this.registry, () => {
        if (this.connections.get(id) === connection) {
          this.connections.delete(id);
          const lease = this.leases.get(id);
          this.leases.delete(id);
          void lease
            ?.close()
            .catch((error) => console.warn("[MCP close]", error));
          this.states.set(id, { ...config, state: "disconnected", tools: [] });
        }
      });
      this.connections.set(id, connection);
      this.states.set(id, { ...config, state: "connecting", tools: [] });
      try {
        const lease = await McpConnectionLease.open(connection);
        this.leases.set(id, lease);
        if (this.connections.get(id) !== connection)
          throw new HostError(
            "CONNECTION_FAILED",
            "mcp",
            "MCP connection closed during startup",
            true,
          );
        try {
          if (persistEnabled) {
            if (this.configuration)
              await this.configuration.setEnabled(
                "mcp",
                id,
                true,
                scope.projectId,
                scope.sessionId,
              );
            else
              await this.writeConfigs(
                (await this.readConfigs()).map((item) =>
                  item.id === id ? { ...item, enabled: true } : item,
                ),
              );
          }
        } catch (cause) {
          throw hostError(cause, "STORAGE_FAILED", "mcp", true);
        }
        this.states.set(id, {
          ...config,
          enabled: true,
          state: "connected",
          tools: lease.names,
        });
      } catch (error) {
        const lease = this.leases.get(id);
        this.leases.delete(id);
        await (lease ? lease.close() : connection.close()).catch((closeError) =>
          console.warn("[MCP cleanup]", closeError),
        );
        const failure = hostError(error, "CONNECTION_FAILED", "mcp", true);
        this.states.set(id, {
          ...config,
          state: "error",
          tools: [],
          error: failure.message,
        });
        throw failure;
      }
    });
  }
  disconnect(
    id: string,
    scope: ConfigurationScope = { projectId: null },
  ): Promise<void> {
    return this.serialize(async () => {
      if (this.configuration) {
        await this.configuration.setEnabled(
          "mcp",
          id,
          false,
          scope.projectId,
          scope.sessionId,
        );
        const server = (await this.readConfigs()).find(
          (item) => item.id === id,
        );
        if (!server || !this.wanted(server)) await this.stop(id);
        return;
      }
      await this.stop(id);
      await this.writeConfigs(
        (await this.readConfigs()).map((item) =>
          item.id === id ? { ...item, enabled: false } : item,
        ),
      );
    });
  }
  remove(id: string): Promise<void> {
    return this.serialize(async () => {
      if (this.configuration) {
        const config = this.configuration;
        await editCompositionLayer(config.file, (document) => {
          document.deleteIn(["profiles", config.profile, "mcp", id]);
        });
        await config.refresh(null);
        await this.stop(id);
        return;
      }
      await this.stop(id);
      const configs = await this.readConfigs();
      await this.writeConfigs(configs.filter((item) => item.id !== id));
    });
  }
  async setEnabled(
    id: string,
    enabled: boolean | null,
    scope: ConfigurationScope = { projectId: null },
  ) {
    if (enabled === true) return this.connect(id, scope);
    if (enabled === false) return this.disconnect(id, scope);
    if (!this.configuration)
      throw new Error("Scoped MCP configuration unavailable");
    await this.configuration.setEnabled(
      "mcp",
      id,
      null,
      scope.projectId,
      scope.sessionId,
    );
    await this.refreshConfiguration();
  }
  async refreshConfiguration() {
    const configs = await this.readConfigs();
    for (const config of configs) {
      const state = this.states.get(config.id);
      // An explicit connect persists its flag only after the handshake succeeds.
      // A concurrent settings read must not close that pending connection.
      if (state?.state === "connecting") continue;
      if (state && (state.name !== config.name || state.url !== config.url))
        await this.stop(config.id);
      if (this.wanted(config)) {
        if (
          !this.connections.has(config.id) &&
          !this.states.get(config.id)?.error
        )
          await this.connect(config.id, undefined, false).catch(() => {});
      } else if (this.connections.has(config.id)) await this.stop(config.id);
    }
    for (const id of this.connections.keys())
      if (!configs.some((config) => config.id === id)) await this.stop(id);
  }
  private wanted(server: McpServerConfig) {
    return this.configuration
      ? this.configuration
          .scopes()
          .some(
            (scope) =>
              this.configuration!.setting(
                "mcp",
                server.id,
                scope.projectId,
                scope.sessionId,
                false,
              ).enabled,
          )
      : server.enabled;
  }
  private async readConfigs(): Promise<McpServerConfig[]> {
    if (!this.configuration) return readJson<McpServerConfig[]>(this.path, []);
    const configs = Object.entries(
      this.configuration.declarations("mcp"),
    ).flatMap(([id, value]) => {
      if (!value.url || !value.name) return [];
      const url = new URL(value.url);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw new Error(
          "MCP endpoints require HTTP(S) URLs without embedded credentials",
        );
      return [
        {
          id,
          name: value.name,
          url: value.url,
          enabled: value.enabled ?? false,
        },
      ];
    });
    for (const config of configs) this.managedIds.add(config.id);
    return configs;
  }
  private async writeConfigs(configs: readonly McpServerConfig[]) {
    if (!this.configuration) return writeJson(this.path, configs);
    const config = this.configuration;
    await editCompositionLayer(config.file, (document) =>
      document.setIn(
        ["profiles", config.profile, "mcp"],
        Object.fromEntries(
          configs.map((item) => [
            item.id,
            { name: item.name, url: item.url, enabled: item.enabled ?? false },
          ]),
        ),
      ),
    );
    await config.refresh(null);
  }
  async close(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((id) => this.stop(id)));
  }
  private async stop(id: string): Promise<void> {
    const connection = this.connections.get(id);
    const lease = this.leases.get(id);
    this.connections.delete(id);
    this.leases.delete(id);
    this.states.delete(id);
    if (lease) await lease.close();
    else await connection?.close();
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => {});
    return result;
  }
}
