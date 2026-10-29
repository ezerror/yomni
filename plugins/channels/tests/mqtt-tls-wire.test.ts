import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer as createTcpServer, type Socket } from "node:net";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { createMqttAdapter } from "../src/adapters/mqtt";
import type { ChannelAccount } from "../src/types";

// Self-signed localhost-only certificate/key generated solely for this fixture.
const cert = await readFile(
  new URL("./fixtures/mqtt-localhost-cert.pem", import.meta.url),
  "utf8",
);
const key = await readFile(
  new URL("./fixtures/mqtt-localhost-key.pem", import.meta.url),
  "utf8",
);

describe("MQTT TLS on the wire", () => {
  it.each([
    ["mqtt", true, false],
    ["mqtts", false, false],
    ["ws", true, true],
    ["wss", false, true],
  ] as const)(
    "uses the TLS switch rather than the %s alias (TLS=%s)",
    async (transport, tls, websocket) => {
      const sockets = new Set<Socket>();
      const observations: { encrypted: boolean; command: number }[] = [];
      const record = (socket: Socket) => {
        sockets.add(socket);
        socket.on("error", () => {});
        socket.on("close", () => sockets.delete(socket));
      };
      const accept = (socket: Socket) => {
        record(socket);
        socket.on("data", (data) => {
          const command = data[0] >> 4;
          observations.push({
            encrypted: Boolean((socket as TLSSocket).encrypted),
            command,
          });
          if (command === 1) socket.write(Buffer.from([0x20, 2, 0, 0]));
          else if (command === 14) socket.end();
        });
      };
      const server = websocket
        ? tls
          ? createHttpsServer({ cert, key })
          : createHttpServer()
        : tls
          ? createTlsServer({ cert, key }, accept)
          : createTcpServer(accept);
      server.on("connection", record);
      const ws = websocket ? new WebSocketServer({ server }) : undefined;
      ws?.on("connection", (socket, request) => {
        socket.on("message", (data) => {
          const command = Buffer.from(data as Buffer)[0] >> 4;
          observations.push({
            encrypted: Boolean((request.socket as TLSSocket).encrypted),
            command,
          });
          if (command === 1) socket.send(Buffer.from([0x20, 2, 0, 0]));
          else if (command === 14) socket.close();
        });
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing broker port");
      const account: ChannelAccount = {
        id: "tls-wire",
        kind: "mqtt",
        name: "TLS fixture",
        projectId: "default",
        enabled: true,
        fields: {
          host: "127.0.0.1",
          port: address.port,
          transport,
          tls_enabled: tls,
          tls_ca_pem: cert,
        },
        selection: {
          profileId: "local",
          model: "test",
          reasoningEffort: "medium",
        },
        responseMode: "invoke",
        showThinking: false,
        showToolHints: false,
      };
      const adapter = createMqttAdapter(account, {
        signal: new AbortController().signal,
        receive: async () => {},
        status: () => {},
      });
      try {
        await adapter.probe();
        expect(observations.find((packet) => packet.command === 1)).toEqual({
          command: 1,
          encrypted: tls,
        });
      } finally {
        await adapter.stop();
        for (const socket of ws?.clients ?? []) socket.terminate();
        if (ws) await new Promise<void>((resolve) => ws.close(() => resolve()));
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    10000,
  );
});
