import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import {
  UnauthorizedError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
import { createHash } from "node:crypto";
import { McpOAuthLoginRequired } from "./mcp-oauth";
import { MCP_SKILLS_EXTENSION, McpSkills } from "./mcp-skills";
import type {
  McpServerConfig,
  ToolContribution,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import type { ToolSetupRequiredResult } from "@yomni/contracts/tool-provider";

export interface McpToolDescriptor {
  readonly name: string;
  readonly definition: ToolDefinition;
  readonly signature: string;
}

function isToolPost(init?: RequestInit): boolean {
  if (init?.method !== "POST" || typeof init.body !== "string") return false;
  try {
    return (
      (JSON.parse(init.body) as { method?: unknown } | null)?.method ===
      "tools/call"
    );
  } catch {
    return false;
  }
}

async function fetchWithoutToolAuthReplay(
  url: string | URL,
  init?: RequestInit,
) {
  const response = await fetch(url, init);
  if (
    (response.status === 401 || response.status === 403) &&
    isToolPost(init)
  ) {
    // The transport would refresh authorization and resend this same request.
    // Auth may have changed after preflight and the server may have received it.
    await response.body?.cancel().catch(() => {});
    throw new StreamableHTTPError(
      response.status,
      "MCP tool authentication failed after dispatch",
    );
  }
  return response;
}

/** A transport owns its client, process, published definitions and in-flight RPCs. */
export class McpConnection {
  private readonly client = new Client(
    { name: "yomni", version: "1.0.0" },
    {
      capabilities: { extensions: { [MCP_SKILLS_EXTENSION]: {} } },
    },
  );
  private readonly transport:
    | StdioClientTransport
    | StreamableHTTPClientTransport
    | SSEClientTransport;
  private readonly controller = new AbortController();
  private readonly outputSchemas = new AjvJsonSchemaValidator();
  private readonly checkToolOAuth: boolean;
  private closing: Promise<void> | undefined;
  private contributions: readonly ToolContribution[] = [];
  private descriptors: readonly McpToolDescriptor[] = [];
  readonly signal = this.controller.signal;
  skillTransport() {
    const capabilities = this.client.getServerCapabilities();
    return capabilities?.resources &&
      capabilities.extensions?.[MCP_SKILLS_EXTENSION]
      ? new McpSkills(this.client, this.signal)
      : undefined;
  }
  constructor(
    readonly config: McpServerConfig,
    onClose: () => void,
    authProvider?: OAuthClientProvider,
  ) {
    this.checkToolOAuth = Boolean(
      authProvider && config.oauth && config.transport !== "stdio",
    );
    const oauthTransport = authProvider
      ? {
          authProvider,
          ...(this.checkToolOAuth ? { fetch: fetchWithoutToolAuthReplay } : {}),
        }
      : {};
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
              ...oauthTransport,
              requestInit: { headers: { ...config.headers } },
            })
          : new StreamableHTTPClientTransport(new URL(config.url!), {
              ...oauthTransport,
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
      if (!this.client.getServerCapabilities()?.tools && this.skillTransport())
        return [];
      const tools: ToolContribution[] = [];
      const descriptors: McpToolDescriptor[] = [];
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
          const validateOutput = tool.outputSchema
            ? this.outputSchemas.getValidator(
                tool.outputSchema as JsonSchemaType,
              )
            : undefined;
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
              if (tool.execution?.taskSupport === "required")
                throw new Error("This MCP tool requires task-based execution");
              if (
                this.checkToolOAuth &&
                (await this.toolSignInRequired(context.signal))
              ) {
                return {
                  error: "Sign in to this connector before running this tool.",
                  code: "TOOL_SETUP_REQUIRED",
                  toolSetup: {
                    kind: "sign-in",
                    page: `instance:${this.config.id}`,
                  },
                } satisfies ToolSetupRequiredResult;
              }
              let result;
              try {
                result = await this.client.request(
                  {
                    method: "tools/call",
                    params: {
                      name: tool.name,
                      arguments: input as Record<string, unknown>,
                    },
                  },
                  CallToolResultSchema,
                  {
                    signal: AbortSignal.any([this.signal, context.signal]),
                    timeout: this.config.toolTimeoutMs ?? 60000,
                  },
                );
              } catch (cause) {
                if (this.signal.aborted || context.signal.aborted) throw cause;
                throw new Error(
                  "MCP_RESULT_UNAVAILABLE: No verifiable response was received. Check the server outcome before retrying.",
                  { cause },
                );
              }
              // These top-level fields are reserved for locally assessed recovery.
              const { toolSetup: _toolSetup, ...output } = result;
              if (output.code === "TOOL_SETUP_REQUIRED") delete output.code;
              if (output.isError)
                return { ...output, mcpOutcome: "server-error" };
              if (
                validateOutput &&
                (!output.structuredContent ||
                  !validateOutput(output.structuredContent).valid)
              )
                return {
                  content: output.content,
                  isError: true,
                  mcpOutcome: "invalid-output",
                  error:
                    "The server response did not match the tool output schema. Check the result or the server before retrying.",
                };
              return output;
            },
          });
          descriptors.push({
            name: tool.name,
            definition: tools[tools.length - 1]!.definition,
            signature: createHash("sha256")
              .update(
                JSON.stringify(tool, (_key, value) =>
                  value && typeof value === "object" && !Array.isArray(value)
                    ? Object.fromEntries(
                        Object.entries(value).sort(([a], [b]) =>
                          a < b ? -1 : a > b ? 1 : 0,
                        ),
                      )
                    : value,
                ),
              )
              .digest("hex"),
          });
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor))
          throw new Error("MCP repeated pagination cursor");
        if (cursor) seen.add(cursor);
      } while (cursor);
      remaining();
      this.contributions = tools;
      this.descriptors = descriptors;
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
  toolDescriptors() {
    return this.descriptors;
  }
  async verify(signal: AbortSignal) {
    await this.client.ping({
      signal: AbortSignal.any([signal, this.signal]),
      timeout: this.config.startupTimeoutMs ?? 15000,
    });
  }
  private async toolSignInRequired(signal: AbortSignal): Promise<boolean> {
    try {
      await this.verify(signal);
      this.signal.throwIfAborted();
      signal.throwIfAborted();
      return false;
    } catch (cause) {
      this.signal.throwIfAborted();
      signal.throwIfAborted();
      if (cause instanceof McpError && cause.code === ErrorCode.MethodNotFound)
        return false;
      if (
        cause instanceof McpOAuthLoginRequired ||
        cause instanceof UnauthorizedError ||
        (cause instanceof StreamableHTTPError && cause.code === 401)
      )
        return true;
      throw new Error(
        "Could not verify this connector before running the tool.",
        { cause },
      );
    }
  }
  isSessionExpired(error: unknown): boolean {
    const cause = error instanceof Error ? (error.cause ?? error) : error;
    return (
      this.transport instanceof StreamableHTTPClientTransport &&
      Boolean(this.transport.sessionId) &&
      cause instanceof StreamableHTTPError &&
      cause.code === 404
    );
  }
  close(): Promise<void> {
    this.controller.abort(new Error("MCP connection closed"));
    this.contributions = [];
    this.descriptors = [];
    return (this.closing ??= this.client.close().catch(() => {}));
  }
}
