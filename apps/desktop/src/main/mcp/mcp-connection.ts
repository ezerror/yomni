import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash } from "node:crypto";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { McpServerConfig } from "@anypal/contracts";
import type { ToolRegistry } from "@anypal/agent-host";

/** One reusable transport owns its registrations. Closing it revokes every tool. */
export class McpConnection {
  private readonly client = new Client({
    name: "pal",
    version: "0.1.0",
  });
  private readonly transport:
    | StreamableHTTPClientTransport
    | StdioClientTransport
    | SSEClientTransport;
  private disposers: (() => void)[] = [];
  private disposed = false;
  constructor(
    private readonly config: McpServerConfig,
    private readonly registry: ToolRegistry,
    onClose: () => void,
    authProvider?: OAuthClientProvider,
  ) {
    this.transport =
      config.transport === "stdio"
        ? new StdioClientTransport({
            command: config.command!,
            args: [...(config.args ?? [])],
            env: { ...getDefaultEnvironment(), ...config.env },
            ...(config.cwd ? { cwd: config.cwd } : {}),
            stderr: "pipe",
          })
        : config.transport === "sse"
          ? new SSEClientTransport(new URL(config.url!), {
              ...(authProvider ? { authProvider } : {}),
              requestInit: { headers: { ...config.headers } },
            })
          : new StreamableHTTPClientTransport(new URL(config.url!), {
              ...(authProvider ? { authProvider } : {}),
              requestInit: {
                redirect: "error",
                headers: { ...config.headers },
              },
            });
    // Drain diagnostic output so a noisy child cannot block on a full pipe.
    if (this.transport instanceof StdioClientTransport)
      this.transport.stderr?.on("data", () => {});
    this.client.onclose = () => {
      this.revoke();
      onClose();
    };
  }
  async open(): Promise<readonly string[]> {
    try {
      const deadline = Date.now() + (this.config.startupTimeoutMs ?? 15_000);
      const remaining = () => {
        const timeout = deadline - Date.now();
        if (timeout <= 0) throw new Error("MCP startup timed out");
        return timeout;
      };
      const registrations: (() => () => void)[] = [];
      // SDK v1's optional sessionId declaration predates exactOptionalPropertyTypes.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.client.connect(
            this.transport as unknown as Parameters<Client["connect"]>[0],
            { timeout: remaining() },
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("MCP startup timed out")),
              remaining(),
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const names: string[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await this.client.listTools(cursor ? { cursor } : {}, {
          timeout: remaining(),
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
                contextCategory: "mcp",
                id,
                title: this.config.name + " / " + tool.name,
                description:
                  this.config.name +
                  " / " +
                  tool.name +
                  ": " +
                  (tool.description ?? ""),
                inputSchema: tool.inputSchema,
                ...(tool.annotations?.readOnlyHint === true
                  ? { concurrency: "independent-read" as const }
                  : {}),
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
                  {
                    signal: context.signal,
                    timeout: this.config.toolTimeoutMs ?? 60_000,
                  },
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
