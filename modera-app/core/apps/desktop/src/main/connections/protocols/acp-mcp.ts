import type { McpServerConfig } from "@modera/contracts";
import type { AcpHandshake } from "./acp-session";

/** Pass only transports the ACP agent advertised during initialization. */
export function acpMcpServers(
  handshake: AcpHandshake,
  configured: readonly McpServerConfig[],
) {
  return configured
    .filter((server) => server.enabled)
    .flatMap((server) => {
      let url: URL;
      try {
        url = new URL(server.url!);
      } catch {
        return [];
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") return [];
      const sse = url.pathname.endsWith("/sse");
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
