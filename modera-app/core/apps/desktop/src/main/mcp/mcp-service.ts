import { randomUUID } from "node:crypto";
import type { McpServerConfig, McpServerStatus } from "@modera/contracts";
import type { ToolRegistry } from "@modera/agent-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { McpConnection } from "./mcp-connection";

/** Configuration/lifecycle facade. The kernel only sees registered tools, never MCP. */
export class McpService {
  private readonly connections = new Map<string, McpConnection>();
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
      if (!config) throw new Error("MCP 配置不存在");
      await this.stop(id);
      const connection = new McpConnection(config, this.registry, () => {
        if (this.connections.get(id) === connection) {
          this.connections.delete(id);
          this.states.set(id, { ...config, state: "disconnected", tools: [] });
        }
      });
      this.connections.set(id, connection);
      this.states.set(id, { ...config, state: "connecting", tools: [] });
      try {
        const names = await connection.open();
        await writeJson(
          this.path,
          (await readJson<McpServerConfig[]>(this.path, [])).map((item) =>
            item.id === id ? { ...item, enabled: true } : item,
          ),
        );
        this.states.set(id, {
          ...config,
          enabled: true,
          state: "connected",
          tools: names,
        });
      } catch (error) {
        await connection.close();
        this.states.set(id, {
          ...config,
          state: "error",
          tools: [],
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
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
    this.connections.delete(id);
    this.states.delete(id);
    await connection?.close();
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => {});
    return result;
  }
}
