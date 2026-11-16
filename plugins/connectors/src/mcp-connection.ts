import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { createHash } from "node:crypto";
import type {
  McpServerConfig,
  ToolContribution,
  ToolContext,
} from "@yomni/contracts";

/** A transport owns its client, process, published definitions and in-flight RPCs. */
export class McpConnection {
  private readonly client = new Client({ name: "yomni", version: "1.0.0" });
  private readonly transport:
    | StdioClientTransport
    | StreamableHTTPClientTransport
    | SSEClientTransport;
  private readonly controller = new AbortController();
  private closing: Promise<void> | undefined;
  private contributions: readonly ToolContribution[] = [];
  readonly signal = this.controller.signal;
  constructor(
    readonly config: McpServerConfig,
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
    if (this.transport instanceof StdioClientTransport)
      this.transport.stderr?.on("data", () => {});
    this.client.onclose = () => {
      this.controller.abort(new Error("MCP connection closed"));
      onClose();
    };
  }
  async open(
    signal: AbortSignal,
    available: (context: ToolContext) => boolean,
  ): Promise<readonly string[]> {
    const close = () => {
      void this.close();
    };
    signal.addEventListener("abort", close, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + (this.config.startupTimeoutMs ?? 15000);
    const remaining = () => {
      signal.throwIfAborted();
      this.signal.throwIfAborted();
      const n = deadline - Date.now();
      if (n <= 0) throw new Error("MCP startup timed out");
      return n;
    };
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
      clearTimeout(timer);
      const tools: ToolContribution[] = [];
      const names: string[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await this.client.listTools(cursor ? { cursor } : {}, {
          timeout: remaining(),
          signal,
        });
        for (const tool of page.tools) {
          if (names.length >= 100)
            throw new Error("MCP tool limit exceeded (100)");
          if (names.includes(tool.name))
            throw new Error("Duplicate MCP tool name");
          names.push(tool.name);
          tools.push({
            definition: {
              contextCategory: "mcp",
              id:
                "mcp_" +
                createHash("sha256")
                  .update(this.config.id + ":" + tool.name)
                  .digest("hex")
                  .slice(0, 32),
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
              requiredPermissions: [
                this.config.transport === "stdio"
                  ? "yomni.process.spawn"
                  : "yomni.network.fetch",
              ],
            },
            isAvailable: (context) =>
              !this.signal.aborted && available(context),
            execute: async (input, context) => {
              this.signal.throwIfAborted();
              context.signal.throwIfAborted();
              if (!available(context))
                throw new Error(
                  "Enable this connector for the current scope before calling it",
                );
              return this.client.callTool(
                {
                  name: tool.name,
                  arguments: input as Record<string, unknown>,
                },
                undefined,
                {
                  signal: AbortSignal.any([this.signal, context.signal]),
                  timeout: this.config.toolTimeoutMs ?? 60000,
                },
              );
            },
          });
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor))
          throw new Error("MCP repeated pagination cursor");
        if (cursor) seen.add(cursor);
      } while (cursor);
      remaining();
      this.contributions = tools;
      return names;
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", close);
    }
  }
  tools() {
    return this.contributions;
  }
  close(): Promise<void> {
    this.controller.abort(new Error("MCP connection closed"));
    this.contributions = [];
    return (this.closing ??= this.client.close().catch(() => {}));
  }
}
