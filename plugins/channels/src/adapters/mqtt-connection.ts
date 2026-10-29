const tcpTransports = new Set(["tcp", "mqtt", "mqtts"]);
const websocketTransports = new Set(["websocket", "websockets", "ws", "wss"]);

/** Transport names choose a wire family; the TLS field alone chooses encryption. */
export function resolveMqttConnection(
  fields: Readonly<Record<string, unknown>>,
): { url: string; tls: boolean } {
  const host = typeof fields.host === "string" ? fields.host.trim() : "";
  if (!host) throw new Error("Enter a broker host and reconnect.");
  const scheme = host.match(/^([a-z][a-z\d+.-]*):\/\//i);
  const hostProtocol = scheme?.[1].toLowerCase();
  if (hostProtocol && !["mqtt", "mqtts", "ws", "wss"].includes(hostProtocol))
    throw new Error("Use an MQTT or WebSocket broker URL.");
  const transport =
    typeof fields.transport === "string"
      ? fields.transport.trim().toLowerCase()
      : "";
  if (
    transport &&
    !tcpTransports.has(transport) &&
    !websocketTransports.has(transport)
  )
    throw new Error("Choose TCP or WebSocket transport and reconnect.");
  const websocket = transport
    ? websocketTransports.has(transport)
    : hostProtocol === "ws" || hostProtocol === "wss";
  // This is also the credential form's declared default. A URL such as mqtt://
  // must not silently disable the user's checked TLS setting.
  const tls = fields.tls_enabled !== false;
  const protocol = websocket ? (tls ? "wss" : "ws") : tls ? "mqtts" : "mqtt";
  const address = scheme ? host.slice(scheme[0].length) : host;
  // A neutral scheme retains explicit :80/:443 before switching URL families.
  const original = new URL(`mqtt://${address}`);
  if (!original.hostname)
    throw new Error("Enter a valid broker host and reconnect.");
  const defaultPort = websocket ? (tls ? 443 : 80) : tls ? 8883 : 1883;
  const port =
    original.port ||
    (fields.port !== undefined && fields.port !== null && fields.port !== ""
      ? fields.port
      : defaultPort);
  if (!/^\d+$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535)
    throw new Error("Enter a broker port between 1 and 65535.");
  const target = new URL(`${protocol}://${address}`);
  target.port = String(port);
  return { url: target.toString(), tls };
}
