import { createHash, randomUUID } from "node:crypto";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { join } from "node:path";
import type {
  PluginContext,
  ServiceCallContext,
  PluginService,
  ToolContribution,
  ToolContext,
  ConnectorCatalogEntry,
  ConnectorCreateInput,
  ConnectorUpdateInput,
  ConnectorInstance,
  ConfigurationScope,
  McpServerConfig,
} from "@yomni/contracts";
import type {
  ConnectorConfigurationProjection,
  McpConfigurationSnapshot,
} from "@yomni/contracts/connectors-entry";
import { builtinConnectors } from "./connector-catalog";
import { ConnectorStore, type ConnectorRecord } from "./store";
import { secretCodec } from "./secret-codec";
import { McpOAuth } from "./mcp-oauth";
import { McpConnection, type McpToolDescriptor } from "./mcp-connection";
import { parseMcpSource, validateMcpConfig } from "./mcp-config";
import type { McpSkills } from "./mcp-skills";
import { McpEventsHttp } from "./mcp-events";
import { auth, extractWWWAuthenticateParams } from "@modelcontextprotocol/sdk/client/auth.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";

const globalScope: ConfigurationScope = { projectId: null };
const hash = (input: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(input, (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value,
      ),
    )
    .digest("hex");
const toolSignatures = (tools: readonly McpToolDescriptor[]) =>
  hash(tools.map(({ signature }) => signature).sort());
interface Connection {
  readonly client: McpConnection;
  readonly config: McpServerConfig;
  names: readonly string[];
  epoch: number | string;
}
interface ActiveCall {
  id: string;
  scope: ConfigurationScope;
  controller: AbortController;
}
interface StdioStartup {
  readonly controller: AbortController;
  readonly work: Promise<void>;
  waiters: number;
}
interface Snapshot {
  scope: ConfigurationScope;
  controller: AbortController;
  revision: string;
  ids: readonly string[];
  detach(): void;
}

/** Owns configuration, encrypted credentials, scoped switches, OAuth and every MCP resource. */
export class ConnectorsOwner {
  private readonly store: ConnectorStore;
  private readonly oauth: McpOAuth;
  private readonly connections = new Map<string, Connection>();
  private readonly eventOnly = new Map<string, string>();
  private readonly cached = new Map<string, readonly McpToolDescriptor[]>();
  private readonly startups = new Map<string, StdioStartup>();
  private readonly pending = new Map<
    string,
    {
      controller: AbortController;
      scope?: ConfigurationScope;
      recovering?: true;
    }
  >();
  private readonly errors = new Map<string, string>();
  private readonly active = new Set<ActiveCall>();
  private readonly snapshots = new Set<Snapshot>();
  private readonly changed = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private watcher: AsyncIterableIterator<number> | undefined;
  private watching: Promise<void> | undefined;
  private readonly plans = new Map<
    string,
    {
      config: Omit<McpServerConfig, "id">;
      caller: string;
      projectId: string | undefined;
      sessionId: string | undefined;
      createdAt: number;
      signal: AbortSignal;
      detach(): void;
    }
  >();
  private installs: Promise<unknown> = Promise.resolve();
  private closed = false;
  private revision = 0;
  constructor(private readonly host: PluginContext) {
    const codec = secretCodec(host);
    this.store = new ConnectorStore(
      join(host.storagePath, "connectors.json"),
      codec,
    );
    this.oauth = new McpOAuth(
      join(host.storagePath, "oauth.json"),
      codec,
      async (url) => {
        const shell = host.services?.shell;
        if (!shell)
          throw new Error(
            "Enable a platform shell provider to complete connector sign-in",
          );
        await shell.call("openExternal", { url });
      },
    );
    this.oauth.onChanged((id) => {
      for (const snapshot of this.snapshots)
        if (snapshot.ids.includes(id))
          snapshot.controller.abort(new Error("Connector credentials changed"));
    });
  }
  async initialize() {
    await this.store.initialize();
    if (this.host.catalog) {
      this.watcher = this.host.catalog.changes(this.host.signal);
      this.watching = (async () => {
        for await (const _change of this.watcher!) {
          if (this.closed) return;
          await this.refresh();
        }
      })();
      void this.watching.catch(() => {});
    }
    await this.refresh();
  }
  currentRevision() {
    return this.revision;
  }
  onChanged(callback: () => void) {
    this.changed.add(callback);
    return () => this.changed.delete(callback);
  }
  private notify() {
    this.revision++;
    for (const callback of this.changed) callback();
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(() => {
      this.host.signal.throwIfAborted();
      if (this.closed) throw new Error("Connector provider is closed");
      return operation();
    });
    this.queue = result.catch(() => {});
    return result;
  }
  catalog(): readonly ConnectorCatalogEntry[] {
    const entries: ConnectorCatalogEntry[] = builtinConnectors.map(
      (definition) => ({
        ...definition,
        id: `builtin:${definition.id}`,
        source: { kind: "builtin" },
        available: true,
      }),
    );
    for (const entry of this.host.catalog?.list() ?? []) {
      if (
        entry.manifest.id === this.host.pluginId ||
        entry.manifest.kind === "skill"
      )
        continue;
      const source = {
        kind: "plugin" as const,
        pluginId: entry.manifest.id,
        name: entry.manifest.name,
      };
      const grouped = new Set<string>();
      for (const definition of entry.manifest.connectors ?? []) {
        entries.push({
          ...definition,
          id: `${entry.manifest.id}:${definition.id}`,
          source,
          available: entry.enabled && (entry.available || entry.demandable),
        });
        if (definition.connection.type === "native")
          for (const id of definition.connection.toolIds) grouped.add(id);
      }
      const remaining = (entry.manifest.tools ?? []).filter(
        (tool) => !grouped.has(tool.id),
      );
      if (remaining.length)
        entries.push({
          id: `${entry.manifest.id}:$tools`,
          name: entry.manifest.name,
          description: entry.manifest.description ?? "",
          ...(entry.manifest.locales
            ? {
                // A partial translation may localize just the name. Keep the
                // package's own description ahead of a fallback translation.
                locales: Object.fromEntries(
                  Object.entries(entry.manifest.locales).map(
                    ([locale, copy]) => [
                      locale,
                      {
                        description: entry.manifest.description ?? "",
                        ...copy,
                      },
                    ],
                  ),
                ),
              }
            : {}),
          ...(entry.manifest.icon ? { icon: entry.manifest.icon } : {}),
          source,
          available: entry.enabled && (entry.available || entry.demandable),
          connection: {
            type: "native",
            toolIds: remaining.map((tool) => tool.id),
          },
        });
    }
    return entries;
  }
  private definition(id: string) {
    const entry = this.catalog().find((item) => item.id === id);
    if (!entry)
      throw new Error(
        "Connector definition is unavailable; reload the catalog",
      );
    return entry;
  }
  private available(row: ConnectorRecord) {
    return (
      !row.definitionId ||
      this.catalog().some(
        (entry) => entry.id === row.definitionId && entry.available,
      )
    );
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
          throw new Error(
            "Check the connector credential format and try again",
          );
        values[key] = value.trim();
      }
    }
    for (const field of fields) {
      if (field.required && !values[field.id])
        throw new Error("Enter the required connector credentials");
      if (field.target.type === "url" && values[field.id])
        validateMcpConfig({
          name: "Connector",
          transport: "http",
          url: values[field.id],
        });
    }
    return Object.fromEntries(
      fields.flatMap((field) =>
        values[field.id] ? [[field.id, values[field.id]!]] : [],
      ),
    );
  }
  private async config(row: ConnectorRecord): Promise<McpServerConfig> {
    const payload = await this.store.payload(row);
    if (!row.definitionId)
      return {
        ...validateMcpConfig({ ...payload.config, name: row.name }),
        id: row.id,
      };
    const definition = this.definition(row.definitionId);
    if (!definition.available)
      throw new Error(
        "Enable and authorize the connector source before connecting",
      );
    if (definition.connection.type !== "mcp")
      throw new Error("MCP connector definition required");
    const config = structuredClone(definition.connection.config);
    const headers = { ...config.headers },
      env = { ...config.env };
    const values = payload.values ?? {};
    for (const field of definition.fields ?? [])
      if (field.target.type === "url" && values[field.id])
        Object.assign(config, { url: values[field.id] });
    for (const field of definition.fields ?? []) {
      const value = values[field.id];
      if (!value || field.target.type === "url") continue;
      if (field.target.type === "query") {
        const url = new URL(config.url!);
        url.searchParams.set(
          field.target.name,
          (field.target.prefix ?? "") + value,
        );
        Object.assign(config, { url: url.href });
      } else
        (field.target.type === "header" ? headers : env)[field.target.name] =
          (field.target.prefix ?? "") + value;
    }
    const stdio =
      config.transport === "stdio" || (!config.transport && !!config.command);
    return {
      ...validateMcpConfig({
        ...config,
        ...(stdio ? { env } : { headers }),
        name: row.name,
      }),
      id: row.id,
    };
  }
  private wanted(row: ConnectorRecord) {
    return (
      this.available(row) &&
      this.store
        .scopes()
        .some((scope) => this.store.setting(row.id, scope).enabled)
    );
  }
  async list(scope: ConfigurationScope): Promise<readonly ConnectorInstance[]> {
    const instances = await Promise.all(
      this.store.list().map(async (row) => {
        const definition = row.definitionId
          ? this.catalog().find((entry) => entry.id === row.definitionId)
          : undefined;
        const setting = this.store.setting(row.id, scope);
        const connection = this.connections.get(row.id);
        const cached =
          setting.enabled && !this.errors.has(row.id)
            ? this.cached.get(row.id)
            : undefined;
        let values: Record<string, string> = {};
        let readable = true;
        try {
          values = (await this.store.payload(row)).values ?? {};
        } catch {
          readable = false;
        }
        let authState: "signed-in" | "signed-out" | "authorizing" | undefined;
        try {
          const config = await this.config(row);
          if (config.oauth) authState = await this.oauth.state(config);
        } catch {}
        return {
          id: row.id,
          ...(row.definitionId ? { definitionId: row.definitionId } : {}),
          name: row.name,
          description: definition?.description ?? "",
          ...(definition?.icon ? { icon: definition.icon } : {}),
          source: row.source,
          connectionType: "mcp" as const,
          enabled: setting.enabled,
          enabledSource: setting.source,
          projectOverride: setting.override,
          state: !this.available(row)
            ? ("unavailable" as const)
            : !readable || this.errors.has(row.id)
              ? ("error" as const)
              : connection || this.eventOnly.has(row.id)
                ? ("connected" as const)
                : this.pending.has(row.id)
                  ? ("connecting" as const)
                  : ("disconnected" as const),
          ...(authState ? { authState } : {}),
          ...(cached && !connection && !this.pending.has(row.id)
            ? { onDemand: true as const }
            : {}),
          tools: connection?.names ?? cached?.map((tool) => tool.name) ?? [],
          configuredFields: Object.keys(values),
          fieldValues: Object.fromEntries(
            (definition?.fields ?? [])
              .filter((field) => !field.secret && values[field.id])
              .map((field) => [field.id, values[field.id]!]),
          ),
          removable: true,
        };
      }),
    );
    return [...instances, ...(await this.nativeInstances(scope))];
  }
  private toolScope(scope: ConfigurationScope) {
    return {
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
    };
  }
  async servers(
    scope: ConfigurationScope,
    managed = true,
  ): Promise<readonly import("@yomni/contracts").McpServerStatus[]> {
    const instances = await this.list(scope);
    return Promise.all(
      instances
        .filter(
          (row) =>
            row.connectionType === "mcp" &&
            (managed || row.source.kind === "custom"),
        )
        .map(async (row) => {
          let projection: Partial<ConnectorConfigurationProjection> = {};
          try {
            projection = await this.configuration(row.id);
          } catch {}
          return {
            ...projection,
            id: row.id,
            name: row.name,
            enabled: row.enabled,
            ...(row.enabledSource ? { enabledSource: row.enabledSource } : {}),
            ...(row.projectOverride !== undefined
              ? { projectOverride: row.projectOverride }
              : {}),
            ...(row.authState ? { authState: row.authState } : {}),
            ...(row.onDemand ? { onDemand: true as const } : {}),
            state: row.state === "unavailable" ? ("error" as const) : row.state,
            tools: row.tools,
            toolProvider: {
              owner: this.host.pluginId,
              service: this.host.pluginId + ".tools",
              toolIds: (
                this.connections.get(row.id)?.client.toolDescriptors() ??
                (row.onDemand ? this.cached.get(row.id) : undefined) ??
                []
              ).map((tool) => tool.definition.id),
            },
          };
        }),
    );
  }
  private async nativeInstances(
    scope: ConfigurationScope,
  ): Promise<readonly ConnectorInstance[]> {
    const catalog = this.catalog().filter(
      (definition) => definition.connection.type === "native",
    );
    if (!catalog.length) return [];
    const handle = this.host.services?.toolCatalog;
    const settings = handle
      ? await (
          handle.call(
            "settings",
            { scope: this.toolScope(scope) },
            this.toolScope(scope),
          ) as Promise<
            import("@yomni/contracts/agent-tools").AgentToolsSettings
          >
        ).catch(() => undefined)
      : undefined;
    return catalog.map((definition) => {
      const ids =
        definition.connection.type === "native"
          ? definition.connection.toolIds
          : [];
      const entries =
        settings?.tools.filter(
          (tool) =>
            ids.includes(tool.definition.id) &&
            definition.source.kind === "plugin" &&
            tool.owner === definition.source.pluginId,
        ) ?? [];
      const available = definition.available && !!settings;
      return {
        id: "native:" + definition.id,
        definitionId: definition.id,
        name: definition.name,
        description: definition.description,
        ...(definition.icon ? { icon: definition.icon } : {}),
        source: definition.source,
        connectionType: "native",
        enabled:
          entries.length > 0 && entries.every((entry) => entry.scopeEnabled),
        enabledSource: entries[0]?.scopeSource ?? "default",
        projectOverride:
          entries.length &&
          entries.every(
            (entry) => entry.scopeOverride === entries[0]?.scopeOverride,
          )
            ? entries[0]!.scopeOverride
            : null,
        state: !available
          ? "unavailable"
          : entries.some((entry) => entry.scopeEnabled)
            ? "connected"
            : "disconnected",
        tools: ids,
        configuredFields: [],
        fieldValues: {},
        removable: false,
      };
    });
  }
  private async setNativeEnabled(
    id: string,
    enabled: boolean | null,
    scope: ConfigurationScope,
  ) {
    const definition = this.definition(id.slice(7));
    if (definition.connection.type !== "native")
      throw new Error("Native connector definition required");
    if (enabled === true && !definition.available)
      throw new Error(
        "Enable and authorize the connector source before enabling its tools",
      );
    const sourceId =
      definition.source.kind === "plugin"
        ? definition.source.pluginId
        : undefined;
    const catalog = this.host.services?.toolCatalog;
    const settings = catalog
      ? ((await catalog.call(
          "settings",
          { scope: this.toolScope(scope) },
          this.toolScope(scope),
        )) as import("@yomni/contracts/agent-tools").AgentToolsSettings)
      : undefined;
    if (
      !sourceId ||
      !settings ||
      !definition.connection.toolIds.every((id) =>
        settings.tools.some(
          (tool) => tool.owner === sourceId && tool.definition.id === id,
        ),
      )
    )
      throw new Error(
        "Reload the connector catalog before changing its tool group",
      );
    const handle = this.host.services?.toolManagement;
    if (!handle)
      throw new Error(
        "Enable the Agent tools management provider to change native connector switches",
      );
    await handle.call(
      "setToolsEnabled",
      {
        tools: definition.connection.toolIds,
        enabled,
        scope: this.toolScope(scope),
      },
      this.toolScope(scope),
    );
    this.notify();
  }
  async configurations(
    scope: ConfigurationScope,
  ): Promise<readonly McpServerConfig[]> {
    const rows = this.store
      .list()
      .filter(
        (row) =>
          this.available(row) && this.store.setting(row.id, scope).enabled,
      );
    return Promise.all(
      rows.map(async (row) => {
        const config = await this.config(row);
        if (row.approvedConfiguration !== hash(config))
          throw new Error(
            "Connect again to authorize the changed server configuration",
          );
        if (!config.oauth) return { ...config, enabled: true };
        const tokens = await (await this.oauth.provider(config)).tokens();
        if (!tokens)
          throw new Error(
            "Sign in to the connector before using it with a native CLI",
          );
        const { oauth, ...rest } = config;
        return {
          ...rest,
          enabled: true,
          headers: {
            ...config.headers,
            Authorization: `Bearer ${tokens.access_token}`,
          },
        };
      }),
    );
  }
  async snapshot(
    scope: ConfigurationScope,
    context: ServiceCallContext,
    lifetime?: AbortSignal,
  ): Promise<McpConfigurationSnapshot> {
    const configurations = await this.configurations(scope);
    context.signal.throwIfAborted();
    const controller = new AbortController();
    const revision = hash(configurations);
    const revoke = () =>
      controller.abort(new Error("Connector configuration lease ended"));
    const owner = AbortSignal.any([
      context.ownerSignal ?? context.signal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
      ...(context.callerAuthority ? [context.callerAuthority.signal] : []),
      ...(lifetime ? [lifetime] : []),
    ]);
    const snapshot: Snapshot = {
      scope,
      controller,
      revision,
      ids: configurations.map((config) => config.id),
      detach: () => {
        owner.removeEventListener("abort", revoke);
        this.host.signal.removeEventListener("abort", revoke);
        this.snapshots.delete(snapshot);
      },
    };
    owner.addEventListener("abort", revoke, { once: true });
    this.host.signal.addEventListener("abort", revoke, { once: true });
    controller.signal.addEventListener("abort", snapshot.detach, {
      once: true,
    });
    if (owner.aborted || this.host.signal.aborted) revoke();
    else this.snapshots.add(snapshot);
    return { revision, configurations, signal: controller.signal };
  }
  async configuration(id: string): Promise<ConnectorConfigurationProjection> {
    const row = this.record(id);
    const config = await this.config(row);
    const { env, headers, args, ...rest } = config;
    if (rest.url) {
      const url = new URL(rest.url);
      url.search = "";
      Object.assign(rest, { url: url.href });
    }
    return {
      ...rest,
      configuredArguments: args?.length ?? 0,
      configuredEnvironment: Object.keys(env ?? {}),
      configuredHeaders: Object.keys(headers ?? {}),
    };
  }
  private projection(
    config: McpServerConfig,
  ): ConnectorConfigurationProjection {
    const { args, env, headers, ...value } = config;
    if (value.url) {
      const url = new URL(value.url);
      url.search = "";
      Object.assign(value, { url: url.href });
    }
    return {
      ...value,
      configuredArguments: args?.length ?? 0,
      configuredEnvironment: Object.keys(env ?? {}),
      configuredHeaders: Object.keys(headers ?? {}),
    };
  }
  resolveSource(source: string, context: ServiceCallContext) {
    assertServiceCallPermissions(context, ["yomni.connectors.write"]);
    const configs = parseMcpSource(source);
    const now = Date.now();
    for (const [id, entry] of this.plans)
      if (now - entry.createdAt > 1800000) {
        entry.detach();
        this.plans.delete(id);
      }
    return {
      kind: "mcp" as const,
      plans: configs.map((config) => {
        const id = randomUUID(),
          signal = AbortSignal.any([
            this.host.signal,
            context.ownerSignal ?? context.signal,
            ...(context.authorizationSignal
              ? [context.authorizationSignal]
              : []),
          ]);
        const revoke = () => {
          this.plans.get(id)?.detach();
          this.plans.delete(id);
        };
        const entry = {
          config,
          caller: context.caller,
          projectId: context.projectId,
          sessionId: context.sessionId,
          createdAt: now,
          signal,
          detach: () => signal.removeEventListener("abort", revoke),
        };
        signal.addEventListener("abort", revoke, { once: true });
        signal.throwIfAborted();
        this.plans.set(id, entry);
        return { kind: "mcp" as const, ...this.projection({ ...config, id }) };
      }),
    };
  }
  private plan(id: string, context: ServiceCallContext) {
    const entry = this.plans.get(id);
    if (
      !entry ||
      entry.caller !== context.caller ||
      entry.projectId !== context.projectId ||
      entry.sessionId !== context.sessionId ||
      entry.signal.aborted ||
      Date.now() - entry.createdAt > 1800000
    )
      throw new Error(
        "Plan belongs to another conversation or has expired; resolve it again",
      );
    return entry;
  }
  previewPlan(
    id: string,
    context: ServiceCallContext,
  ): import("@yomni/contracts/connectors-entry").McpInstallPlan {
    assertServiceCallPermissions(context, ["yomni.connectors.read"], {
      readOnly: true,
    });
    return {
      kind: "mcp",
      ...this.projection({ ...this.plan(id, context).config, id }),
    };
  }
  installPlan(
    planId: string,
    selectedScope: "global" | "project",
    context: ServiceCallContext,
  ): Promise<import("@yomni/contracts/connectors-entry").McpInstallResult> {
    assertServiceCallPermissions(context, ["yomni.connectors.write"]);
    if (selectedScope === "project" && !context.projectId)
      throw new Error("Project scope requires a project");
    const pending = this.installs
      .catch(() => {})
      .then(async () => {
        context.signal.throwIfAborted();
        const plan = this.plan(planId, context),
          config = plan.config;
        if (!config.oauth)
          this.requireExecution(context, { ...config, id: "pending" });
        const normalize = ({
          id: _id,
          enabled: _enabled,
          ...value
        }: McpServerConfig) => hash(value);
        let existing: ConnectorRecord | undefined;
        for (const row of this.store.list())
          if (
            row.source.kind === "custom" &&
            normalize(await this.config(row)) ===
              normalize({ ...config, id: "pending" })
          ) {
            existing = row;
            break;
          }
        const id =
          existing?.id ??
          (await this.save({ ...config, enabled: false }, context));
        try {
          context.signal.throwIfAborted();
          if (
            normalize(await this.config(this.record(id))) !==
            normalize({ ...config, id })
          )
            throw new Error(
              "Configuration changed; resolve the installation plan again",
            );
          if (!config.oauth)
            await this.setEnabled(
              id,
              true,
              {
                projectId:
                  selectedScope === "project" ? context.projectId! : null,
              },
              context,
            );
        } catch (error) {
          const current = this.store.get(id);
          if (
            !existing &&
            current &&
            normalize(await this.config(current)) ===
              normalize({ ...config, id })
          )
            await this.remove(id);
          throw error;
        }
        plan.detach();
        this.plans.delete(planId);
        const scope = {
          projectId: selectedScope === "project" ? context.projectId! : null,
          ...(context.sessionId ? { sessionId: context.sessionId } : {}),
        };
        const server = (await this.servers(scope)).find(
          (item) => item.id === id,
        );
        return {
          status: existing
            ? ("already_installed" as const)
            : ("installed" as const),
          ...(server ? { server } : {}),
          message: config.oauth
            ? "MCP configuration saved. Complete OAuth login in connector settings before using its tools."
            : "MCP handshake and tool discovery succeeded. Invoke a discovered tool to verify the requested task; connection alone does not prove tool behavior.",
        };
      });
    this.installs = pending.catch(() => {});
    return pending;
  }
  private record(id: string) {
    const row = this.store.get(id);
    if (!row)
      throw Object.assign(
        new Error("Connector configuration was removed; reload the list"),
        { code: "NOT_FOUND", source: "connectors", retryable: false },
      );
    return row;
  }
  parseSource(source: string) {
    return parseMcpSource(source);
  }
  readConfiguration(id: string) {
    return this.config(this.record(id));
  }
  importConfigs(inputs: readonly unknown[], context: ServiceCallContext) {
    const configurations = inputs.map((input) => validateMcpConfig(input));
    for (const config of configurations)
      if (config.enabled)
        this.requireExecution(context, { ...config, id: "pending" });
    return this.serialize(async () => {
      const ids = await this.store.import(configurations);
      for (const [index, id] of ids.entries())
        if (configurations[index]?.enabled) {
          await this.store.approve(
            id,
            hash(await this.config(this.record(id))),
          );
          await this.store.setEnabled(id, true, globalScope);
        }
      await this.refreshNow();
      return ids;
    });
  }
  create(input: ConnectorCreateInput) {
    return this.serialize(async () => {
      const definition = this.definition(input.definitionId);
      if (definition.connection.type !== "mcp")
        throw new Error("Native connectors are supplied by their provider");
      const requested = input.name.trim();
      let name = requested;
      const names = new Set(
        this.store
          .list()
          .filter((row) => row.definitionId === definition.id)
          .map((row) => row.name),
      );
      for (let suffix = 2; names.has(name); suffix++)
        name = `${requested.slice(0, 190)} (${suffix})`;
      const id = await this.store.save(
        { name, definitionId: definition.id, source: definition.source },
        { values: this.values(definition, input.values ?? {}) },
      );
      this.notify();
      return id;
    });
  }
  private requireExecution(
    context: ServiceCallContext,
    config: McpServerConfig,
  ) {
    const permission =
      config.transport === "stdio"
        ? "yomni.process.spawn"
        : "yomni.network.fetch";
    this.requirePermission(context, permission);
  }
  private requirePermission(context: ServiceCallContext, permission: string) {
    const caller = context.callerAuthority;
    if (
      !caller ||
      !caller.available() ||
      caller.signal.aborted ||
      caller.readOnly ||
      !caller.grantedPermissions.includes(permission) ||
      (caller.permissionBudget && !caller.permissionBudget.includes(permission))
    )
      throw Object.assign(
        new Error(`Connector execution requires ${permission}`),
        { code: "PERMISSION" },
      );
  }
  update(input: ConnectorUpdateInput, context: ServiceCallContext) {
    this.abort(input.id);
    return this.serialize(async () => {
      const row = this.record(input.id);
      if (!row.definitionId)
        throw new Error("Use the MCP configuration editor for custom servers");
      const definition = this.definition(row.definitionId);
      const previous = (await this.store.payload(row)).values ?? {};
      if (this.wanted(row))
        this.requireExecution(context, await this.config(row));
      await this.store.save(
        { ...row, name: input.name.trim() },
        { values: this.values(definition, input.values ?? {}, previous) },
      );
      await this.stop(row.id);
      if (this.wanted(this.record(row.id)))
        await this.store.approve(
          row.id,
          hash(await this.config(this.record(row.id))),
        );
      await this.refreshNow();
    });
  }
  save(
    input: Omit<McpServerConfig, "id"> & { id?: string },
    context: ServiceCallContext,
  ) {
    if (input.id?.startsWith("native:"))
      throw new Error("Native connectors are supplied by their provider");
    if (input.id) this.abort(input.id);
    return this.serialize(async () => {
      const { id, ...value } = input;
      const previous = id ? this.store.get(id) : undefined;
      if (previous?.definitionId)
        throw new Error(
          "Use connector settings to edit this managed configuration",
        );
      const config = validateMcpConfig(value);
      const activating =
        input.enabled === true || (previous && this.wanted(previous));
      if (activating)
        this.requireExecution(context, { ...config, id: id ?? "pending" });
      const saved = await this.store.save(
        {
          ...(id ? { id } : {}),
          name: config.name,
          source: { kind: "custom" },
        },
        { config },
      );
      if (input.enabled !== undefined)
        await this.store.setEnabled(saved, input.enabled, globalScope);
      if (activating)
        await this.store.approve(
          saved,
          hash(await this.config(this.record(saved))),
        );
      await this.stop(saved);
      this.oauth.cancel(saved);
      await this.refreshNow();
      return saved;
    });
  }
  private abort(id: string) {
    this.cached.delete(id);
    this.startups
      .get(id)
      ?.controller.abort(new Error("Connector configuration changed"));
    this.pending
      .get(id)
      ?.controller.abort(new Error("Connector configuration changed"));
    this.oauth.cancel(id);
    for (const call of this.active)
      if (call.id === id)
        call.controller.abort(new Error("Connector configuration changed"));
  }
  async setEnabled(
    id: string,
    enabled: boolean | null,
    scope: ConfigurationScope,
    context: ServiceCallContext,
  ) {
    const signal = context.signal;
    if (id.startsWith("native:"))
      return this.setNativeEnabled(id, enabled, scope);
    this.record(id);
    if (enabled !== true) {
      const pending = this.pending.get(id);
      if (pending) {
        const affectsConnection = pending.recovering
          ? !this.store.keepsEnabledScope(id, enabled, scope)
          : !pending.scope ||
            (pending.scope.projectId === scope.projectId &&
              (!scope.sessionId ||
                pending.scope.sessionId === scope.sessionId));
        if (affectsConnection)
          pending.controller.abort(new Error("Connector scope was disabled"));
      }
      for (const call of this.active)
        if (
          call.id === id &&
          call.scope.projectId === scope.projectId &&
          (!scope.sessionId || call.scope.sessionId === scope.sessionId)
        )
          call.controller.abort(new Error("Connector scope was disabled"));
    }
    return this.serialize(async () => {
      signal.throwIfAborted();
      if (enabled === true) {
        const config = await this.config(this.record(id));
        this.requireExecution(context, config);
        await this.store.approve(id, hash(config));
        await this.ensure(this.record(id), signal, scope);
      }
      signal.throwIfAborted();
      await this.store.setEnabled(id, enabled, scope);
      if (enabled === false) this.errors.delete(id);
      for (const call of this.active)
        if (call.id === id && !this.store.setting(id, call.scope).enabled)
          call.controller.abort(new Error("Connector scope was disabled"));
      await this.refreshNow();
    });
  }
  async remove(id: string) {
    if (id.startsWith("native:"))
      throw new Error(
        "Disable the native connector or remove its source plugin",
      );
    this.abort(id);
    return this.serialize(async () => {
      this.record(id);
      await this.store.remove(id);
      await this.stop(id);
      await this.oauth.clear(id);
      await this.refreshNow();
    });
  }
  async testConnection(
    id: string,
    scope: ConfigurationScope,
    context: ServiceCallContext,
  ) {
    return this.serialize(async () => {
      context.signal.throwIfAborted();
      const row = this.record(id);
      if (!this.store.setting(id, scope).enabled)
        throw new Error("Enable the connector in this scope before testing");
      const config = await this.config(row);
      this.requireExecution(context, config);
      if (row.approvedConfiguration !== hash(config))
        throw new Error(
          "Connect again to authorize the changed server configuration",
        );
      const live = this.connections.get(id);
      if (live && hash(live.config) === hash(config)) {
        await live.client.verify(context.signal);
        return;
      }
      if (live) await this.stop(id);
      await this.ensure(row, context.signal, scope);
    });
  }
  private async ensure(
    row: ConnectorRecord,
    signal: AbortSignal,
    scope?: ConfigurationScope,
    recovering?: true,
  ) {
    const config = await this.config(row);
    signal.throwIfAborted();
    if (row.approvedConfiguration !== hash(config))
      throw new Error(
        "Connect again to authorize the changed server configuration",
      );
    if (
      !this.host.grantedPermissions.has(
        config.transport === "stdio"
          ? "yomni.process.spawn"
          : "yomni.network.fetch",
      )
    )
      throw new Error("Authorize the connector provider before connecting");
    if (this.connections.has(row.id) || this.eventOnly.get(row.id) === hash(config)) return;
    const controller = new AbortController();
    this.pending.set(row.id, {
      controller,
      ...(scope ? { scope } : {}),
      ...(recovering ? { recovering } : {}),
    });
    const combined = AbortSignal.any([
      signal,
      controller.signal,
      this.host.signal,
    ]);
    let client: McpConnection | undefined;
    try {
      const provider = config.oauth
        ? await this.oauth.provider(config)
        : undefined;
      combined.throwIfAborted();
      const candidate = new McpConnection(
        config,
        () => {
          if (this.connections.get(row.id)?.client === candidate) {
            this.connections.delete(row.id);
            this.notify();
          }
        },
        provider,
      );
      client = candidate;
      const names = await client.open(
        combined,
        (context) =>
          this.available(row) &&
          this.store.setting(row.id, {
            projectId: context.projectId ?? null,
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          }).enabled,
      );
      combined.throwIfAborted();
      const cached = this.cached.get(row.id);
      const epoch =
        cached &&
        toolSignatures(cached) === toolSignatures(client.toolDescriptors())
          ? toolSignatures(cached)
          : ++this.revision;
      if (config.transport === "stdio") {
        await (
          client.skillTransport()
            ? this.store.clearToolCache(row.id)
            : this.store.cacheTools(
                row.id,
                hash(config),
                client.toolDescriptors(),
              )
        ).catch(() => {});
        combined.throwIfAborted();
      }
      this.connections.set(row.id, {
        client,
        config,
        names,
        epoch,
      });
      this.cached.delete(row.id);
      this.errors.delete(row.id);
      this.notify();
    } catch (error) {
      await client?.close();
      if (!combined.aborted && config.transport === "http" &&
          await this.eventClient(config).discover(combined).catch(() => false)) {
        this.eventOnly.set(row.id, hash(config));
        this.errors.delete(row.id);
        this.notify();
        return;
      }
      if (!combined.aborted) {
        this.cached.delete(row.id);
        this.errors.set(
          row.id,
          "Connection failed. Check the server settings and connect again.",
        );
        this.notify();
      }
      if (combined.aborted) throw error;
      throw Object.assign(
        new Error(
          "Connection failed. Check the server settings and connect again.",
          { cause: error },
        ),
        { code: "CONNECTION_FAILED", source: "connectors", retryable: true },
      );
    } finally {
      if (this.pending.get(row.id)?.controller === controller)
        this.pending.delete(row.id);
    }
  }
  private async stop(id: string) {
    this.abort(id);
    const connection = this.connections.get(id);
    this.connections.delete(id);
    this.eventOnly.delete(id);
    await connection?.client.close();
    this.notify();
  }
  private recoverSession(id: string, failed: Connection): void {
    if (this.closed || this.connections.get(id) !== failed) return;
    // Retire this client before scheduling the handshake. Other calls on the
    // same session can fail too, but only the first retires it.
    this.connections.delete(id);
    const closed = failed.client.close();
    this.notify();
    void this.serialize(async () => {
      await closed;
      const row = this.store.get(id);
      if (!row || !this.wanted(row) || this.connections.has(id)) return;
      try {
        await this.ensure(row, this.host.signal, undefined, true);
      } finally {
        this.notify();
      }
    }).catch(() => {});
  }
  refresh() {
    return this.serialize(() => this.refreshNow());
  }
  private async refreshNow() {
    const nextCache = new Map<string, readonly McpToolDescriptor[]>();
    for (const [id, connection] of this.connections) {
      const row = this.store.get(id);
      let current: McpServerConfig | undefined;
      try {
        if (row && this.wanted(row)) current = await this.config(row);
      } catch {}
      if (!current || hash(current) !== hash(connection.config))
        await this.stop(id);
    }
    for (const [id, configuration] of this.eventOnly) {
      const row = this.store.get(id);
      if (!row || !this.wanted(row) || !this.available(row) ||
          (await this.config(row).then(hash).catch(() => undefined)) !== configuration)
        await this.stop(id);
    }
    for (const row of this.store.list())
      if (
        this.wanted(row) &&
        !this.connections.has(row.id) &&
        !this.eventOnly.has(row.id) &&
        !this.errors.has(row.id)
      ) {
        try {
          const config = await this.config(row);
          const cached =
            config.transport === "stdio" &&
            this.host.grantedPermissions.has("yomni.process.spawn")
              ? await this.store.cachedTools(row, hash(config))
              : undefined;
          if (cached) {
            nextCache.set(row.id, cached);
            continue;
          }
          await this.ensure(row, this.host.signal);
        } catch {}
      }
    this.cached.clear();
    for (const [id, tools] of nextCache) this.cached.set(id, tools);
    for (const snapshot of this.snapshots) {
      let revision: string | undefined;
      try {
        revision = hash(await this.configurations(snapshot.scope));
      } catch {}
      if (revision !== snapshot.revision)
        snapshot.controller.abort(
          new Error("Connector scope or configuration changed"),
        );
    }
    this.notify();
  }
  toolSnapshot(scope: ConfigurationScope) {
    const selected = this.tools(scope);
    const epochs = this.store
      .list()
      .filter((row) => this.store.setting(row.id, scope).enabled)
      .flatMap(({ id }) => {
        const live = this.connections.get(id);
        if (live) return [[id, live.epoch]];
        const cached = this.cachedAvailable(id, scope) && this.cached.get(id);
        return cached ? [[id, toolSignatures(cached)]] : [];
      })
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    return {
      revision: hash(epochs),
      tools: selected,
    };
  }
  private async startCached(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.connections.has(id)) return;
    let startup = this.startups.get(id);
    if (!startup || startup.controller.signal.aborted) {
      const controller = new AbortController();
      const work = this.serialize(async () => {
        controller.signal.throwIfAborted();
        if (this.connections.has(id)) return;
        const row = this.record(id);
        if (!this.wanted(row) || !this.cached.has(id))
          throw new Error(
            "Enable and test this connector before running its tools",
          );
        try {
          await this.ensure(row, controller.signal, undefined, true);
        } catch (error) {
          if (!controller.signal.aborted) this.cached.delete(id);
          this.notify();
          throw error;
        }
      });
      startup = { controller, work, waiters: 0 };
      const current = startup;
      this.startups.set(id, current);
      void work
        .finally(() => {
          if (this.startups.get(id) === current) this.startups.delete(id);
        })
        .catch(() => {});
    }
    const { controller, work } = startup;
    startup.waiters++;
    let abort: () => void = () => {};
    try {
      await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
        }),
      ]);
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", abort);
      if (--startup.waiters === 0 && !this.connections.has(id))
        controller.abort();
    }
  }
  private cachedAvailable(id: string, scope: ConfigurationScope) {
    const row = this.store.get(id);
    return (
      !!row &&
      this.available(row) &&
      this.host.grantedPermissions.has("yomni.process.spawn") &&
      this.store.setting(id, scope).enabled
    );
  }
  skillServers(scope: ConfigurationScope) {
    return [...this.connections]
      .filter(
        ([id, connection]) =>
          this.store.setting(id, scope).enabled &&
          !connection.client.signal.aborted &&
          connection.client.skillTransport(),
      )
      .map(([id, connection]) => ({ id, name: connection.config.name }));
  }
  async withSkills<T>(
    id: string,
    scope: ConfigurationScope,
    lifetime: AbortSignal,
    action: (
      transport: McpSkills,
      identity: string,
      signal: AbortSignal,
    ) => Promise<T>,
  ): Promise<T> {
    const connection = this.connections.get(id);
    const transport = connection?.client.skillTransport();
    if (!connection || !transport)
      throw new Error("Connect the MCP skill source before using it");
    const controller = new AbortController();
    const call = { id, scope, controller };
    this.active.add(call);
    const signal = AbortSignal.any([
      lifetime,
      controller.signal,
      this.host.signal,
      connection.client.signal,
    ]);
    const identity = async () => {
      signal.throwIfAborted();
      const row = this.record(id);
      if (
        !this.store.setting(id, scope).enabled ||
        this.connections.get(id) !== connection
      )
        throw new Error(
          "MCP skill source is no longer available in this scope",
        );
      const config = await this.config(row);
      const configuration = hash(config);
      if (
        !this.host.grantedPermissions.has(
          config.transport === "stdio"
            ? "yomni.process.spawn"
            : "yomni.network.fetch",
        ) ||
        row.approvedConfiguration !== configuration ||
        hash(connection.config) !== configuration
      )
        throw new Error(
          "Authorize the current MCP skill source before using it",
        );
      const credentials = config.oauth
        ? await this.oauth.credentialIdentity(config)
        : undefined;
      signal.throwIfAborted();
      return hash([configuration, credentials]);
    };
    try {
      const before = await identity();
      const result = await action(transport, before, signal);
      if (before !== (await identity()))
        throw new Error("MCP skill credentials changed. Try again.");
      return result;
    } catch (error) {
      if (connection.client.isSessionExpired(error))
        this.recoverSession(id, connection);
      throw error;
    } finally {
      this.active.delete(call);
    }
  }
  async eventSources(projectId: string) {
    const scope = { projectId };
    const candidates = this.store.list().filter((row) =>
      this.available(row) && this.store.setting(row.id, scope).enabled,
    );
    return (await Promise.all(candidates.map(async (row) => {
      try {
        const config = await this.config(row);
        return config.transport === "http" && row.approvedConfiguration === hash(config)
          ? { id: row.id, name: row.name }
          : undefined;
      } catch {
        return undefined;
      }
    }))).filter((source) => source !== undefined);
  }

  private eventLease(id: string, projectId: string, lifetime: AbortSignal) {
    const scope = { projectId };
    const controller = new AbortController();
    const call = { id, scope, controller };
    const signal = AbortSignal.any([lifetime, controller.signal, this.host.signal]);
    signal.throwIfAborted();
    this.active.add(call);
    const close = () => {
      controller.abort();
      this.active.delete(call);
    };
    signal.addEventListener("abort", () => this.active.delete(call), { once: true });
    const check = async () => {
      signal.throwIfAborted();
      const row = this.record(id);
      if (!this.available(row) || !this.store.setting(id, scope).enabled ||
          !this.host.grantedPermissions.has("yomni.network.fetch"))
        throw new Error("Enable the MCP event source in this project.");
      const config = await this.config(row);
      const configuration = hash(config);
      if (config.transport !== "http" || !config.url || row.approvedConfiguration !== configuration)
        throw new Error("Authorize the current HTTP connector before listening for events.");
      const credentials = config.oauth ? await this.oauth.credentialIdentity(config) : undefined;
      signal.throwIfAborted();
      return { config, identity: hash([configuration, credentials]) };
    };
    return { signal, close, check };
  }

  private eventClient(config: McpServerConfig) {
    const url = new URL(config.url!);
    return new McpEventsHttp(async ({ headers, body, signal }) => {
      const provider = config.oauth ? await this.oauth.provider(config) : undefined;
      const merged = new Headers(config.headers);
      headers.forEach((value, key) => merged.set(key, value));
      const post = async () => {
        signal.throwIfAborted();
        const tokens = await provider?.tokens();
        if (tokens) merged.set("Authorization", "Bearer " + tokens.access_token);
        return fetch(url, { method: "POST", headers: merged, body, signal, redirect: "error" });
      };
      const response = await post();
      if (!provider || response.status !== 401) return response;
      const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
      await response.body?.cancel();
      const authorized = await auth(provider, {
        serverUrl: url,
        ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
        ...(scope ? { scope } : {}),
        fetchFn: (input, init) => fetch(input, { ...init, signal, redirect: "error" }),
      });
      if (authorized !== "AUTHORIZED")
        throw new Error("Sign in to the MCP connector before listening for events.");
      return post();
    });
  }

  async eventTypes(id: string, projectId: string, lifetime: AbortSignal) {
    const lease = this.eventLease(id, projectId, lifetime);
    try {
      const before = await lease.check();
      const events = await this.eventClient(before.config).list(lease.signal);
      if ((await lease.check()).identity !== before.identity)
        throw new Error("The MCP event source changed. Refresh and try again.");
      return events.filter((event) => event.delivery.includes("push"));
    } finally {
      lease.close();
    }
  }

  async validateEvent(input: { id: string; name: string; arguments: Record<string, unknown> }, projectId: string, lifetime: AbortSignal) {
    const event = (await this.eventTypes(input.id, projectId, lifetime)).find(({ name }) => name === input.name);
    if (!event) throw new Error("Choose an event type offered by the connector.");
    const validate = new AjvJsonSchemaValidator().getValidator(event.inputSchema as JsonSchemaType);
    if (!validate(input.arguments).valid)
      throw new Error("The event filter does not match the connector's input schema.");
  }

  openEventStream(input: { id: string; name: string; arguments: Record<string, unknown>; cursor: string | null }, projectId: string, lifetime: AbortSignal) {
    const lease = this.eventLease(input.id, projectId, lifetime);
    const createClient = this.eventClient.bind(this);
    const frames = (async function* () {
      try {
        const before = await lease.check();
        const client = createClient(before.config);
        const event = (await client.list(lease.signal)).find(({ name }) => name === input.name);
        if (!event) throw new Error("Choose an event type offered by the connector.");
        const validator = new AjvJsonSchemaValidator();
        const validate = (schema: Record<string, unknown>, data: unknown) =>
          validator.getValidator(schema as JsonSchemaType)(data).valid;
        if (!validate(event.inputSchema, input.arguments))
          throw new Error("The event filter does not match the connector's input schema.");
        for await (const frame of client.stream({ event, arguments: input.arguments, cursor: input.cursor }, lease.signal)) {
          if ((await lease.check()).identity !== before.identity)
            throw new Error("The MCP event source changed. Reconnect to continue.");
          if (frame.kind === "event" && !validate(event.payloadSchema, frame.event.data))
            throw new Error("The connector returned an event that does not match its payload schema.");
          yield frame;
        }
      } finally {
        lease.close();
      }
    })();
    return { signal: lease.signal, close: lease.close, frames };
  }

  tools(scope: ConfigurationScope): readonly ToolContribution[] {
    const live = [...this.connections]
      .filter(([id]) => this.store.setting(id, scope).enabled)
      .flatMap(([id, connection]) =>
        connection.client.tools().map((tool) => ({
          ...tool,
          execute: async (input: unknown, context: ToolContext) => {
            const scope = {
              projectId: context.projectId ?? null,
              sessionId: context.sessionId,
            };
            const controller = new AbortController();
            const call = { id, scope, controller };
            this.active.add(call);
            const signal = AbortSignal.any([
              context.signal,
              controller.signal,
              this.host.signal,
            ]);
            try {
              return await tool.execute(input, { ...context, signal });
            } catch (error) {
              if (connection.client.isSessionExpired(error))
                this.recoverSession(id, connection);
              throw error;
            } finally {
              this.active.delete(call);
            }
          },
        })),
      );
    const cached = [...this.cached]
      .filter(([id]) => this.cachedAvailable(id, scope))
      .flatMap(([id, tools]) =>
        tools.map(
          (descriptor): ToolContribution => ({
            definition: descriptor.definition,
            isAvailable: (context) =>
              this.cachedAvailable(id, {
                projectId: context.projectId ?? null,
                sessionId: context.sessionId,
              }),
            execute: async (input, context) => {
              const scope = {
                projectId: context.projectId ?? null,
                sessionId: context.sessionId,
              };
              const controller = new AbortController();
              const call = { id, scope, controller };
              this.active.add(call);
              const signal = AbortSignal.any([
                context.signal,
                controller.signal,
                this.host.signal,
              ]);
              try {
                if (!this.cachedAvailable(id, scope))
                  throw new Error(
                    "Enable this connector for the current scope before calling it",
                  );
                const row = this.record(id);
                const config = await this.config(row);
                signal.throwIfAborted();
                if (
                  config.transport !== "stdio" ||
                  row.approvedConfiguration !== hash(config)
                )
                  throw new Error(
                    "Connect again to authorize the changed server configuration",
                  );
                await this.startCached(id, signal);
                const connection = this.connections.get(id);
                const discovered = connection?.client
                  .toolDescriptors()
                  .find(
                    (tool) => tool.definition.id === descriptor.definition.id,
                  );
                if (
                  !connection ||
                  hash(config) !== hash(connection.config) ||
                  discovered?.signature !== descriptor.signature
                )
                  throw new Error(
                    "The MCP tool changed. Refresh the tool list before trying again.",
                  );
                const tool = connection.client
                  .tools()
                  .find(
                    (tool) => tool.definition.id === descriptor.definition.id,
                  );
                if (!tool)
                  throw new Error("The MCP tool is no longer available");
                return await tool.execute(input, { ...context, signal });
              } finally {
                this.active.delete(call);
              }
            },
          }),
        ),
      );
    return [...live, ...cached];
  }
  async login(
    id: string,
    scope: ConfigurationScope,
    context: ServiceCallContext,
  ) {
    const row = this.record(id);
    const config = await this.config(row);
    if (!config.oauth)
      throw new Error("OAuth is not configured for this connector");
    this.requireExecution(context, config);
    this.requirePermission(context, "yomni.process.spawn");
    await this.serialize(() => this.stop(id));
    await this.oauth.login(
      config,
      AbortSignal.any([
        context.signal,
        ...(context.ownerSignal ? [context.ownerSignal] : []),
        ...(context.authorizationSignal ? [context.authorizationSignal] : []),
        this.host.signal,
      ]),
    );
    context.signal.throwIfAborted();
    if (hash(await this.config(this.record(id))) !== hash(config))
      throw new Error("Connector configuration changed during sign-in");
    await this.setEnabled(id, true, scope, context);
  }
  cancelLogin(id: string) {
    this.oauth.cancel(id);
  }
  logout(id: string) {
    this.abort(id);
    return this.serialize(async () => {
      await this.stop(id);
      await this.oauth.clear(id);
      this.notify();
    });
  }
  async close() {
    this.closed = true;
    for (const plan of this.plans.values()) plan.detach();
    this.plans.clear();
    for (const entry of this.pending.values()) entry.controller.abort();
    for (const startup of this.startups.values()) startup.controller.abort();
    for (const call of this.active) call.controller.abort();
    for (const snapshot of this.snapshots) snapshot.controller.abort();
    await this.oauth.close();
    await Promise.all([...this.connections.keys()].map((id) => this.stop(id)));
    await this.queue;
    await this.watcher?.return?.();
    await this.watching?.catch(() => {});
    await this.store.flush();
  }
}
