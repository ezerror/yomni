import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHash } from "node:crypto";
import type { McpServerConfig } from "@modera/contracts";
import type { ToolRegistry } from "@modera/agent-host";

/** One reusable transport owns its registrations. Closing it revokes every tool. */
export class McpConnection {
  private readonly client = new Client({
    name: "modera",
    version: "0.1.0",
  });
  private readonly transport: StreamableHTTPClientTransport;
  private disposers: (() => void)[] = [];
  private disposed = false;
  constructor(
    private readonly config: McpServerConfig,
    private readonly registry: ToolRegistry,
    onClose: () => void,
  ) {
    this.transport = new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { redirect: "error" },
    });
    this.client.onclose = () => {
      this.revoke();
      onClose();
    };
  }
  async open(): Promise<readonly string[]> {
    try {
      const registrations: (() => () => void)[] = [];
      // SDK v1's optional sessionId declaration predates exactOptionalPropertyTypes.
      await this.client.connect(
        this.transport as unknown as Parameters<Client["connect"]>[0],
        { timeout: 15_000 },
      );
      const names: string[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await this.client.listTools(cursor ? { cursor } : {}, {
          timeout: 15_000,
        });
        if (this.disposed) throw new Error("MCP connection closed");
        for (const tool of page.tools) {
          if (names.length >= 100)
            throw new Error("MCP tool limit exceeded (100)");
          const id =
            "mcp_" +
            createHash("sha256")
              .update(this.config.id + ":" + tool.name)
              .digest("hex")
              .slice(0, 32);
          registrations.push(() =>
            this.registry.register(this.config.id, {
              definition: {
                id,
                title: this.config.name + " / " + tool.name,
                description: (
                  this.config.name +
                  " / " +
                  tool.name +
                  ": " +
                  (tool.description ?? "")
                ).slice(0, 2000),
                inputSchema: tool.inputSchema,
                requiredPermissions: ["pal.network.fetch"],
              },
              execute: async (input, context) => {
                if (this.disposed) throw new Error("MCP disconnected");
                return this.client.callTool(
                  {
                    name: tool.name,
                    arguments: input as Record<string, unknown>,
                  },
                  undefined,
                  { signal: context.signal, timeout: 60_000 },
                );
              },
            }),
          );
          names.push(tool.name);
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor))
          throw new Error("MCP repeated pagination cursor");
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (this.disposed) throw new Error("MCP connection closed");
      for (const register of registrations) this.disposers.push(register());
      return names;
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  private revoke(): void {
    this.disposed = true;
    this.disposers.splice(0).forEach((dispose) => dispose());
  }
  async close(): Promise<void> {
    this.revoke();
    await this.client.close().catch(() => {});
  }
}
