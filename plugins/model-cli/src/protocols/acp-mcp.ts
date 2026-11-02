import type { McpServerConfig } from "@anypal/contracts";
import type { AcpHandshake } from "./acp-session";
import { resolve } from "node:path";

type AcpMcpServer =
  | {
      name: string;
      command: string;
      args: string[];
      env: { name: string; value: string }[];
    }
  | {
      type: "http" | "sse";
      name: string;
      url: string;
      headers: { name: string; value: string }[];
    };

/** Pass only transports the ACP agent advertised during initialization. */
export function acpMcpServers(
  handshake: AcpHandshake,
  configured: readonly McpServerConfig[],
  sessionCwd?: string,
): AcpMcpServer[] {
  return configured
    .filter((server) => server.enabled)
    .flatMap((server): AcpMcpServer[] => {
      if (server.transport === "stdio" || server.command) {
        if (!server.command) return [];
        if (
          server.cwd &&
          (!sessionCwd || resolve(server.cwd) !== resolve(sessionCwd))
        )
          throw new Error(
            `MCP ${server.name}: ACP does not support a separate working directory. Use the session directory or remove the server working directory.`,
          );
        return [
          {
            name: server.name,
            command: server.command,
            args: [...(server.args ?? [])],
            env: Object.entries(server.env ?? {}).map(([name, value]) => ({
              name,
              value,
            })),
          },
        ];
      }
      // Headers come from the explicitly authorized configuration service.
      // OAuth refresh credentials remain in their owner and never enter this session.
      let url: URL;
      try {
        url = new URL(server.url!);
      } catch {
        return [];
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") return [];
      const sse =
        server.transport === "sse" ||
        (!server.transport && url.pathname.endsWith("/sse"));
      if (sse && !handshake.agentCapabilities?.mcpCapabilities?.sse) return [];
      if (!sse && !handshake.agentCapabilities?.mcpCapabilities?.http)
        return [];
      return [
        {
          type: sse ? "sse" : "http",
          name: server.name,
          url: server.url!,
          headers: Object.entries(server.headers ?? {}).map(
            ([name, value]) => ({ name, value }),
          ),
        },
      ];
    });
}
