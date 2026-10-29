import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMqttAdapter } from "../src/adapters/mqtt";
import type { ChannelAccount, ChannelMessage } from "../src/types";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

interface Publication {
  payload: string;
  topic?: string;
  packetId?: number;
  qos?: 0 | 1;
  dup?: boolean;
}
interface Peer {
  socket: Socket;
  clientId?: string;
  clean?: boolean;
  sessionPresent?: boolean;
  acknowledgements: number[];
}

function frame(header: number, payload: Buffer): Buffer {
  let remaining = payload.length;
  const length: number[] = [];
  do {
    const byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    length.push(byte | (remaining ? 128 : 0));
  } while (remaining);
  return Buffer.concat([Buffer.from([header, ...length]), payload]);
}

function publication(packet: Publication): Buffer {
  const topic = Buffer.from(packet.topic ?? "devices/robot/in");
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16BE(topic.length);
  const qos = packet.qos ?? 1;
  const id = Buffer.alloc(qos ? 2 : 0);
  if (qos) id.writeUInt16BE(packet.packetId ?? 17);
  return frame(
    0x30 | (qos << 1) | (packet.dup ? 8 : 0),
    Buffer.concat([prefix, topic, id, Buffer.from(packet.payload)]),
  );
}

async function fixture(
  options: { clean?: boolean; resumed?: boolean; early?: Publication } = {},
) {
  const peers: Peer[] = [];
  const server = createServer((socket) => {
    const peer: Peer = { socket, acknowledgements: [] };
    peers.push(peer);
    socket.on("error", () => {});
    let buffered = Buffer.alloc(0);
    socket.on("data", (data) => {
      buffered = Buffer.concat([buffered, data]);
      while (buffered.length >= 2) {
        let length = 0,
          multiplier = 1,
          offset = 1,
          byte: number;
        do {
          if (offset >= buffered.length) return;
          byte = buffered[offset++];
          length += (byte & 127) * multiplier;
          multiplier *= 128;
        } while (byte & 128);
        if (buffered.length < offset + length) return;
        const command = buffered[0] >> 4;
        const payload = buffered.subarray(offset, offset + length);
        buffered = buffered.subarray(offset + length);
        if (command === 1) {
          const flagsOffset = 2 + payload.readUInt16BE(0) + 1;
          peer.clean = !!(payload[flagsOffset] & 2);
          const clientOffset = flagsOffset + 3;
          const clientLength = payload.readUInt16BE(clientOffset);
          peer.clientId = payload
            .subarray(clientOffset + 2, clientOffset + 2 + clientLength)
            .toString();
          const resumed = !peer.clean && options.resumed && peers.length > 1;
          peer.sessionPresent = !!resumed;
          const connack = Buffer.from([0x20, 2, resumed ? 1 : 0, 0]);
          socket.write(
            options.early
              ? Buffer.concat([connack, publication(options.early)])
              : connack,
          );
        } else if (command === 8) {
          // The adapter subscribes one topic at QoS 1; retain the actual packet ID.
          socket.write(Buffer.from([0x90, 3, payload[0], payload[1], 1]));
        } else if (command === 4) {
          peer.acknowledgements.push(payload.readUInt16BE(0));
        } else if (command === 12) socket.write(Buffer.from([0xd0, 0]));
        else if (command === 14) socket.end();
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    for (const peer of peers) peer.socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing local MQTT broker port");
  const received: ChannelMessage[] = [];
  const executed = new Set<string>();
  const host = {
    signal: new AbortController().signal,
    receive: vi.fn(async (message: ChannelMessage) => {
      received.push(message);
      executed.add(message.id);
    }),
    status: vi.fn(),
  };
  const account: ChannelAccount = {
    id: "delivery-fixture",
    kind: "mqtt",
    name: "MQTT delivery fixture",
    projectId: "project",
    enabled: true,
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium",
    },
    fields: {
      host: "127.0.0.1",
      port: address.port,
      transport: "mqtt",
      tls_enabled: false,
      qos: 1,
      clean_session: options.clean ?? true,
    },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  };
  const adapter = createMqttAdapter(account, host);
  cleanups.push(() => adapter.stop());
  await adapter.start();
  const send = async (packets: Publication[], peer = peers.at(-1)!) => {
    const acknowledgements = peer.acknowledgements.length;
    peer.socket.write(Buffer.concat(packets.map(publication)));
    const count = packets.filter((packet) => packet.qos !== 0).length;
    if (count)
      await vi.waitFor(() =>
        expect(peer.acknowledgements).toHaveLength(acknowledgements + count),
      );
  };
  const reconnect = async () => {
    const previous = peers.at(-1)!;
    const count = peers.length;
    const connected = host.status.mock.calls.filter(
      ([state]) => state === "connected",
    ).length;
    previous.socket.destroy();
    await vi.waitFor(() => expect(peers).toHaveLength(count + 1), {
      timeout: 4000,
    });
    await vi.waitFor(() =>
      expect(
        host.status.mock.calls.filter(([state]) => state === "connected")
          .length,
      ).toBeGreaterThan(connected),
    );
    expect(peers.at(-1)!.clientId).toBe(previous.clientId);
    return peers.at(-1)!;
  };
  return { account, host, adapter, peers, received, executed, send, reconnect };
}

describe("MQTT inbound delivery identities", () => {
  it("coalesces the original QoS 1 PUBLISH and its DUP without a business ID", async () => {
    const value = await fixture();
    await value.send([
      { payload: "run the command" },
      { payload: "run the command", dup: true },
    ]);
    expect(value.received).toHaveLength(1);
    expect(value.executed.size).toBe(1);
    expect(value.received[0].text).toBe("run the command");
    expect(value.peers[0].acknowledgements).toEqual([17, 17]);
  });

  it("allocates a new delivery when the same packet ID and payload are reused with DUP 0", async () => {
    const value = await fixture();
    await value.send([
      { payload: "run again" },
      { payload: "run again", dup: true },
    ]);
    await value.send([
      { payload: "run again" },
      { payload: "run again", dup: true },
    ]);
    expect(value.received).toHaveLength(2);
    expect(new Set(value.received.map((message) => message.id)).size).toBe(2);
    expect(value.executed.size).toBe(2);
  });

  it("does not merge changed payloads or topics that reuse the packet ID", async () => {
    const value = await fixture();
    await value.send([
      { payload: "first" },
      { payload: "second", dup: true },
      { payload: "second", dup: true },
      { payload: "second", topic: "commands/robot/in", dup: true },
      { payload: "second", topic: "commands/robot/in", dup: true },
    ]);
    expect(
      value.received.map((message) => [message.text, message.metadata?.topic]),
    ).toEqual([
      ["first", "devices/robot/in"],
      ["second", "devices/robot/in"],
      ["second", "commands/robot/in"],
    ]);
    expect(value.executed.size).toBe(3);
  });

  it("accepts a previously unseen DUP as the first visible delivery", async () => {
    const value = await fixture();
    await value.send([
      { payload: "first visible copy", dup: true },
      { payload: "first visible copy", dup: true },
    ]);
    expect(value.received).toHaveLength(1);
    expect(value.executed.size).toBe(1);
  });

  it("keeps QoS 0 publications distinct when no packet identifier exists", async () => {
    const value = await fixture();
    await value.send([
      { payload: "repeat QoS zero", qos: 0 },
      { payload: "repeat QoS zero", qos: 0 },
      { payload: '{"temperature":2}', packetId: 65535 },
    ]);
    expect(value.received).toHaveLength(2);
    expect(value.executed.size).toBe(2);
  });

  it("preserves the explicit business ID ahead of transport delivery IDs", async () => {
    const value = await fixture();
    const payload = JSON.stringify({
      id: "business-command",
      text: "run once",
    });
    await value.send([{ payload }, { payload, dup: true }]);
    expect(value.received).toHaveLength(1);
    expect(value.received[0].id).toBe("business-command");
    await value.send([{ payload, packetId: 18 }]);
    expect(value.received.map((message) => message.id)).toEqual([
      "business-command",
      "business-command",
    ]);
    expect(value.executed.size).toBe(1);
  });

  it.each([
    { clean: true, label: "clean session" },
    { clean: false, label: "persistent session rejected by the broker" },
  ])(
    "forgets transport identities on a new $label after reconnect",
    async ({ clean }) => {
      const value = await fixture({ clean });
      await value.send([{ payload: "same text" }]);
      await value.reconnect();
      await value.send([
        { payload: "same text", dup: true },
        { payload: "same text", dup: true },
      ]);
      expect(value.received).toHaveLength(2);
      expect(value.executed.size).toBe(2);
    },
  );

  it("accepts an acknowledged slot reused with only DUP 1 visible after session resume", async () => {
    const value = await fixture({ clean: false, resumed: true });
    await value.send([{ payload: "run again" }]);
    // The broker has received PUBACK, so it can reuse slot 17 for a new command.
    expect(value.peers[0].acknowledgements).toEqual([17]);
    const peer = await value.reconnect();
    expect(peer.clean).toBe(false);
    expect(peer.sessionPresent).toBe(true);
    // The new command's DUP 0 copy was not seen before disconnect. Its retry is
    // the first visible copy, despite having the old slot, topic and payload.
    await value.send([
      { payload: "run again", dup: true },
      { payload: "run again", dup: true },
    ]);
    expect(value.received).toHaveLength(2);
    expect(value.executed.size).toBe(2);
    expect(peer.acknowledgements).toEqual([17, 17]);
    await value.send([
      { payload: "run again" },
      { payload: "run again", dup: true },
    ]);
    expect(value.received).toHaveLength(3);
    expect(value.executed.size).toBe(3);
  });

  it("preserves business IDs for downstream persistent dedupe after session resume", async () => {
    const value = await fixture({ clean: false, resumed: true });
    const payload = JSON.stringify({
      id: "persistent-command",
      text: "run once across reconnects",
    });
    await value.send([{ payload }]);
    await value.reconnect();
    await value.send([
      { payload, dup: true },
      { payload, dup: true },
    ]);
    // Connection-local transport filtering admits the first retry. The stable
    // business ID lets the runtime's durable ledger identify the same command.
    expect(value.received.map((message) => message.id)).toEqual([
      "persistent-command",
      "persistent-command",
    ]);
    expect(value.executed.size).toBe(1);
  });

  it("does not expire a delivery inside the same session merely because wall time advances", async () => {
    const value = await fixture();
    await value.send([{ payload: "late retry" }]);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 86400000);
    await value.send([{ payload: "late retry", dup: true }]);
    expect(value.received).toHaveLength(1);
  });

  it("attaches the receive path before queued publications can follow CONNACK", async () => {
    const value = await fixture({
      clean: false,
      early: { payload: "queued on connection", packetId: 41, dup: true },
    });
    await vi.waitFor(() =>
      expect(value.peers[0].acknowledgements).toEqual([41]),
    );
    expect(value.received).toHaveLength(1);
    expect(value.received[0].text).toBe("queued on connection");
  });

  it("forgets acknowledged slots before queued DUP packets on resumed CONNACK", async () => {
    const value = await fixture({
      clean: false,
      resumed: true,
      early: { payload: "queued on connection", packetId: 41, dup: true },
    });
    await vi.waitFor(() =>
      expect(value.peers[0].acknowledgements).toEqual([41]),
    );
    const peer = await value.reconnect();
    expect(peer.sessionPresent).toBe(true);
    await vi.waitFor(() => expect(peer.acknowledgements).toEqual([41]));
    expect(value.received).toHaveLength(2);
    expect(value.executed.size).toBe(2);
    await value.send([
      { payload: "queued on connection", packetId: 41, dup: true },
    ]);
    expect(value.received).toHaveLength(2);
  });
});
