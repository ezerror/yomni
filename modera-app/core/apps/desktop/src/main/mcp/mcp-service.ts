import { randomUUID } from "node:crypto";
import type { McpServerConfig, McpServerStatus } from "@modera/contracts";
import type { ToolRegistry } from "@modera/agent-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { McpConnection } from "./mcp-connection";
import { McpConnectionLease } from "./mcp-connection-lease";
import { HostError, hostError } from "../infrastructure/host-error";

/** Configuration/lifecycle facade. The kernel only sees registered tools, never MCP. */
export class McpService {
  private readonly connections = new Map<string, McpConnection>();
  private readonly leases = new Map<string, McpConnectionLease>();
  private readonly states = new Map<string, McpServerStatus>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly path: string,
    private readonly registry: ToolRegistry,
  ) {}
  async initialize(): Promise<void> {
    const configs = await readJson<McpServerConfig[]>(this.path, []);
    await Promise.allSettled(
      configs
        .filter((config) => config.enabled)
        .map((config) => this.connect(config.id)),
    );
  }
  async list(): Promise<readonly McpServerStatus[]> {
    const configs = await readJson<McpServerConfig[]>(this.path, []);
    return configs.map(
      (config) =>
        this.states.get(config.id) ?? {
          ...config,
          state: "disconnected",
          tools: [],
        },
    );
  }
  save(input: Omit<McpServerConfig, "id"> & { id?: string }): Promise<void> {
    return this.serialize(async () => {
      const configs = await readJson<McpServerConfig[]>(this.path, []);
      const id = input.id ?? randomUUID();
      await this.stop(id);
      await writeJson(this.path, [
        ...configs.filter((item) => item.id !== id),
        { ...input, id },
      ]);
    });
  }
  connect(id: string): Promise<void> {
    return this.serialize(async () => {
      if (this.states.get(id)?.state === "connected") return;
      const config = (await readJson<McpServerConfig[]>(this.path, [])).find(
        (item) => item.id === id,
      );
      if (!config)
        throw new HostError("NOT_FOUND", "mcp", "MCP 配置不存在", false);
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
          await writeJson(
            this.path,
            (await readJson<McpServerConfig[]>(this.path, [])).map((item) =>
              item.id === id ? { ...item, enabled: true } : item,
            ),
          );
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
  disconnect(id: string): Promise<void> {
    return this.serialize(async () => {
      await this.stop(id);
      await writeJson(
        this.path,
        (await readJson<McpServerConfig[]>(this.path, [])).map((item) =>
          item.id === id ? { ...item, enabled: false } : item,
        ),
      );
    });
  }
  remove(id: string): Promise<void> {
    return this.serialize(async () => {
      await this.stop(id);
      const configs = await readJson<McpServerConfig[]>(this.path, []);
      await writeJson(
        this.path,
        configs.filter((item) => item.id !== id),
      );
    });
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
