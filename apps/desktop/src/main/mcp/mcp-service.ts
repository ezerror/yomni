import { isDeepStrictEqual } from "node:util";
import { mcpConfigInput, validateMcpConfig } from "./mcp-config";
import { randomUUID } from "node:crypto";
import type {
  McpServerConfig,
  McpServerStatus,
  ConfigurationScope,
} from "@anypal/contracts";
import type { PluginConfigStore } from "../plugins/plugin-config-store";
import { editCompositionLayer } from "../plugins/composition-store";
import type { ToolRegistry } from "@anypal/agent-host";
import { McpConnection } from "./mcp-connection";
import type { McpOAuth } from "./mcp-oauth";
import { McpConnectionLease } from "./mcp-connection-lease";
import { HostError, hostError } from "../infrastructure/host-error";
/** Configuration/lifecycle facade. The kernel only sees registered tools, never MCP. */
export class McpService {
  /** Host connector instances resolve their encrypted fields only inside the main process. */
  externalConfigurations?: () => readonly McpServerConfig[];
  async listCustom(scope: ConfigurationScope = { projectId: null }) {
    return (await this.list(scope)).filter(
      (server) => !server.id.startsWith("connector:"),
    );
  }
  /** Model-facing management exposes account status, never resolved connector credentials. */
  async listForTools(scope: ConfigurationScope = { projectId: null }) {
    return (await this.list(scope)).map((server): McpServerStatus => {
      if (!server.id.startsWith("connector:")) return server;
      const {
        id,
        name,
        state,
        tools,
        enabled,
        enabledSource,
        projectOverride,
        authState,
      } = server;
      return {
        id,
        name,
        state,
        tools,
        ...(enabled !== undefined ? { enabled } : {}),
        ...(enabledSource ? { enabledSource } : {}),
        ...(projectOverride !== undefined ? { projectOverride } : {}),
        ...(authState ? { authState } : {}),
      };
    });
  }
  get supportsScopedConfiguration() {
    return !!this.configuration;
  }
  private readonly connections = new Map<string, McpConnection>();
  private readonly leases = new Map<string, McpConnectionLease>();
  private readonly states = new Map<string, McpServerStatus>();
  private readonly invalidConfigs = new Map<string, McpServerStatus>();
  private closing = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly managedIds = new Set<string>();
  constructor(
    private readonly registry: ToolRegistry,
    private readonly configuration: PluginConfigStore,
    private readonly oauth?: McpOAuth,
  ) {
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
    await this.configuration.refresh(null);
    if (this.configuration.layers(null).some((layer) => layer.error)) return;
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
    await this.configuration.refresh(scope.projectId, scope.sessionId);
    const configs = await this.readConfigs();
    return Promise.all(
      [...configs, ...this.invalidConfigs.values()].map(async (config) => ({
        ...(config.oauth && this.oauth
          ? { authState: await this.oauth.state(config) }
          : {}),
        ...(this.invalidConfigs.get(config.id) ??
          this.states.get(config.id) ?? {
            ...config,
            state: "disconnected",
            tools: [],
          }),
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
      })),
    );
  }
  save(
    input: Omit<McpServerConfig, "id"> & {
      id?: string | undefined;
    },
  ): Promise<void> {
    return this.serialize(async () => {
      const { id: requestedId, ...raw } = input;
      if (
        requestedId?.startsWith("connector:") ||
        requestedId?.startsWith("native:")
      )
        throw new Error(
          "Managed connectors must be edited in connector settings",
        );
      const validated = validateMcpConfig(raw);
      const config = this.configuration;
      const id = requestedId ?? randomUUID();
      await config.refresh(null);
      await editCompositionLayer(config.file, (document) => {
        const keys = ["profiles", config.profile, "mcp", id];
        const previousEnabled = document.getIn([...keys, "enabled"]);
        document.setIn(keys, {
          ...Object.fromEntries(
            Object.entries(validated).filter(
              ([, value]) => value !== undefined,
            ),
          ),
          enabled:
            input.enabled !== undefined
              ? input.enabled
              : typeof previousEnabled === "boolean" || previousEnabled === null
                ? previousEnabled
                : false,
        });
      });
      await this.stop(id);
      this.oauth?.cancel(id);
      await config.refresh(null);
      // Reconnect after leaving the mutation queue to avoid recursive queue deadlock.
    }).then(() => this.refreshConfiguration());
  }
  async importConfigs(inputs: readonly Omit<McpServerConfig, "id">[]) {
    const values = inputs.map((input) => validateMcpConfig(input));
    await this.serialize(async () => {
      await this.configuration.refresh(null);
      await editCompositionLayer(this.configuration.file, (document) => {
        for (const value of values)
          document.setIn(
            ["profiles", this.configuration.profile, "mcp", randomUUID()],
            { ...value, enabled: value.enabled ?? false },
          );
      });
      await this.configuration.refresh(null);
    });
    await this.refreshConfiguration();
  }
  connect(
    id: string,
    scope: ConfigurationScope = { projectId: null },
    persistEnabled = true,
  ): Promise<void> {
    return this.serialize(async () => {
      if (this.closing)
        throw new HostError(
          "CONNECTION_FAILED",
          "mcp",
          "MCP service closed",
          false,
        );
      await this.configuration.refresh(scope.projectId, scope.sessionId);
      if (this.closing)
        throw new HostError(
          "CONNECTION_FAILED",
          "mcp",
          "MCP service closed",
          false,
        );
      const config = (await this.readConfigs()).find((item) => item.id === id);
      if (!config && this.invalidConfigs.has(id))
        throw new HostError(
          "CONNECTION_FAILED",
          "mcp",
          this.invalidConfigs.get(id)!.error!,
          false,
        );
      if (!config)
        throw new HostError("NOT_FOUND", "mcp", "MCP 配置不存在", false);
      if (this.states.get(id)?.state === "connected") {
        if (persistEnabled)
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
      const authProvider =
        config.oauth && this.oauth
          ? await this.oauth.provider(config)
          : undefined;
      const connection = new McpConnection(
        config,
        this.registry,
        () => {
          if (this.connections.get(id) === connection) {
            this.connections.delete(id);
            const lease = this.leases.get(id);
            this.leases.delete(id);
            void lease
              ?.close()
              .catch((error) => console.warn("[MCP close]", error));
            this.states.set(id, {
              ...config,
              state: "disconnected",
              tools: [],
            });
          }
        },
        authProvider,
      );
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
            await this.configuration.setEnabled(
              "mcp",
              id,
              true,
              scope.projectId,
              scope.sessionId,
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
      await this.configuration.setEnabled(
        "mcp",
        id,
        false,
        scope.projectId,
        scope.sessionId,
      );
      const server = (await this.readConfigs()).find((item) => item.id === id);
      if (!server || !this.wanted(server)) await this.stop(id);
      return;
    });
  }
  remove(id: string): Promise<void> {
    return this.serialize(async () => {
      const config = this.configuration;
      await editCompositionLayer(config.file, (document) => {
        document.deleteIn(["profiles", config.profile, "mcp", id]);
      });
      await config.refresh(null);
      await this.stop(id);
      await this.oauth?.clear(id);
      return;
    });
  }
  async setEnabled(
    id: string,
    enabled: boolean | null,
    scope: ConfigurationScope = { projectId: null },
  ) {
    if (enabled === true) return this.connect(id, scope);
    if (enabled === false) return this.disconnect(id, scope);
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
      if (
        state &&
        !isDeepStrictEqual(
          Object.fromEntries(
            Object.entries(state).filter(
              ([key]) => !["state", "tools", "error", "enabled"].includes(key),
            ),
          ),
          Object.fromEntries(
            Object.entries(config).filter(([key]) => key !== "enabled"),
          ),
        )
      )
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
      .scopes()
      .some(
        (scope) =>
          this.configuration.setting(
            "mcp",
            server.id,
            scope.projectId,
            scope.sessionId,
            false,
          ).enabled,
      );
  }
  private async readConfigs(): Promise<McpServerConfig[]> {
    this.invalidConfigs.clear();
    const configs = Object.entries(
      this.configuration.declarations("mcp"),
    ).flatMap(([id, value]) => {
      if (Object.keys(value).every((key) => key === "enabled")) return [];
      try {
        const parsed = validateMcpConfig({
          ...value,
          enabled: value.enabled === null ? false : value.enabled,
        });
        return [{ ...parsed, id } as McpServerConfig];
      } catch {
        // Preserve independently valid fields so the settings form can repair one bad field.
        const fields: Record<string, unknown> = {};
        for (const [key, schema] of Object.entries(mcpConfigInput.shape)) {
          const result = schema.safeParse(value[key]);
          if (result.success && result.data !== undefined)
            fields[key] = result.data;
        }
        const editable = fields as Partial<McpServerConfig>;
        this.invalidConfigs.set(id, {
          ...editable,
          id,
          name: editable.name || "MCP",
          enabled: editable.enabled ?? false,
          state: "error",
          tools: [],
          error: "MCP 配置无效，请检查连接类型、地址、命令和超时设置。",
        });
        return [];
      }
    });
    for (const config of this.externalConfigurations?.() ?? []) {
      if (
        !config.id.startsWith("connector:") ||
        configs.some((item) => item.id === config.id)
      )
        throw new Error("Invalid managed connector identity");
      configs.push(config);
    }
    for (const config of configs) this.managedIds.add(config.id);
    return configs;
  }
  async login(id: string, scope: ConfigurationScope = { projectId: null }) {
    await this.configuration.refresh(null);
    const config = (await this.readConfigs()).find((value) => value.id === id);
    if (!config?.oauth || !this.oauth)
      throw new Error("OAuth is not configured");
    await this.serialize(() => this.stop(id));
    await this.oauth.login(config);
    await this.configuration.refresh(null);
    const current = (await this.readConfigs()).find((value) => value.id === id);
    if (
      !current ||
      current.url !== config.url ||
      !isDeepStrictEqual(current.oauth, config.oauth)
    )
      throw new Error("MCP configuration changed during login");
    await this.connect(id, scope);
  }
  cancelLogin(id: string) {
    this.oauth?.cancel(id);
  }
  async logout(id: string) {
    await this.serialize(async () => {
      await this.stop(id);
      await this.oauth?.clear(id);
    });
  }
  async close(): Promise<void> {
    this.closing = true;
    await this.oauth?.close();
    await Promise.all([...this.connections.keys()].map((id) => this.stop(id)));
    await this.queue;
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
