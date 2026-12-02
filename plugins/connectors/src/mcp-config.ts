import { z } from "zod";
import { browserPortAllowed } from "./browser-port";

export const mcpConfigInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    transport: z.enum(["http", "stdio", "sse"]).optional(),
    oauth: z
      .object({
        clientId: z.string().trim().min(1).optional(),
        scopes: z.array(z.string().trim().min(1)).optional(),
        callbackPort: z
          .number()
          .int()
          .min(1)
          .max(65535)
          .refine(
            browserPortAllowed,
            "Choose a browser-accessible OAuth callback port",
          )
          .optional(),
      })
      .strict()
      .optional(),
    url: z.string().trim().url().max(4000).optional(),
    command: z.string().trim().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    cwd: z.string().trim().min(1).optional(),
    headers: z.record(z.string()).optional(),
    startupTimeoutMs: z.number().int().positive().max(2147483647).optional(),
    toolTimeoutMs: z.number().int().positive().max(2147483647).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export function validateMcpConfig(input: unknown) {
  const value = mcpConfigInput.parse(input);
  const transport = value.transport ?? (value.command ? "stdio" : "http");
  if (transport === "stdio") {
    if (!value.command) throw new Error("stdio requires a command");
    if (
      value.url !== undefined ||
      value.headers !== undefined ||
      value.oauth !== undefined
    )
      throw new Error("stdio cannot include URL or HTTP headers");
  } else {
    if (!value.url) throw new Error("HTTP requires a URL");
    const url = new URL(value.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error(
        "Use an HTTP(S) URL without embedded credentials or fragment",
      );
    if (
      value.command !== undefined ||
      value.args !== undefined ||
      value.env !== undefined ||
      value.cwd !== undefined
    )
      throw new Error("HTTP cannot include stdio command settings");
    if (
      value.oauth &&
      Object.keys(value.headers ?? {}).some(
        (key) => key.toLowerCase() === "authorization",
      )
    )
      throw new Error("Choose OAuth or an Authorization header");
    for (const [name, content] of Object.entries(value.headers ?? {}))
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(content))
        throw new Error("Invalid HTTP header");
  }
  return { ...value, transport };
}

export function parseMcpSource(source: string) {
  if (/^https?:\/\//.test(source))
    return [validateMcpConfig({ name: new URL(source).hostname, url: source })];
  const raw: unknown = JSON.parse(source.replace(/^\uFEFF/, ""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Expected a JSON object");
  const record = raw as Record<string, unknown>;
  const container = record.mcpServers ?? record.servers;
  const single =
    "url" in record ||
    "command" in record ||
    "transport" in record ||
    "type" in record;
  const entries = container ?? (single ? null : record);
  if (entries && (typeof entries !== "object" || Array.isArray(entries)))
    throw new Error("Expected a server map");
  const inputs = entries
    ? Object.entries(entries).map(([name, value]) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new Error(name + ": expected a server object");
        return { ...value, name };
      })
    : [record];
  if (!inputs.length || inputs.length > 100)
    throw new Error("Provide 1–100 MCP servers");
  return inputs.map((input) => {
    const { type, transport, disabled, ...value } = input as Record<
      string,
      unknown
    >;
    const selected = transport ?? type;
    try {
      return validateMcpConfig({
        ...value,
        name:
          value.name ??
          (value.url ? new URL(String(value.url)).hostname : "MCP"),
        ...(selected !== undefined
          ? { transport: selected === "streamable-http" ? "http" : selected }
          : {}),
        ...(disabled !== undefined
          ? { enabled: !z.boolean().parse(disabled) }
          : {}),
      });
    } catch (cause) {
      throw new Error(
        String(value.name ?? "MCP") +
          ": " +
          (cause instanceof Error ? cause.message : String(cause)),
      );
    }
  });
}
