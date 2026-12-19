import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMqttAdapter } from "../src/adapters/mqtt";
import type { ChannelAccount, ChannelMessage } from "../src/types";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Publication {
  topic: string;
  payload: string;
  packetId: number;
  sent: boolean;
}
interface Peer {
  socket: Socket;
  clientId: string;
  clean: boolean;
  sessionPresent: boolean;
  subscriptionsAtConnect: string[];
  events: string[];
  closed: boolean;
}
interface Session {
  peer?: Peer;
  subscriptions: Set<string>;
  queue: Publication[];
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

function publication(value: Publication): Buffer {
  const topic = Buffer.from(value.topic);
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16BE(topic.length);
  const id = Buffer.alloc(2);
  id.writeUInt16BE(value.packetId);
  return frame(
    value.sent ? 0x3a : 0x32,
    Buffer.concat([prefix, topic, id, Buffer.from(value.payload)]),
  );
}

function matches(filter: string, topic: string): boolean {
  const parts = topic.split("/");
  const filters = filter.split("/");
  return (
    filters.every(
      (part, index) =>
        part === "#" ||
        (index < parts.length && (part === "+" || part === parts[index])),
    ) &&
    (filters.at(-1) === "#" || parts.length === filters.length)
  );
}

/** Real TCP MQTT 3.1.1 peer with broker-owned subscriptions and offline QoS 1. */
async function broker() {
  const peers: Peer[] = [];
  const sessions = new Map<string, Session>();
  let packetId = 100;
  const server = createServer((socket) => {
    const peer: Peer = {
      socket,
      clientId: "",
      clean: true,
      sessionPresent: false,
      subscriptionsAtConnect: [],
      events: [],
      closed: false,
    };
    let session: Session | undefined;
    let buffered = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("close", () => {
      peer.closed = true;
      if (session?.peer !== peer) return;
      session.peer = undefined;
      if (peer.clean && sessions.get(peer.clientId) === session)
        sessions.delete(peer.clientId);
    });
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
          const previous = sessions.get(peer.clientId);
          peer.sessionPresent = !peer.clean && !!previous;
          previous?.peer?.socket.destroy();
          session = peer.sessionPresent
            ? previous!
            : { subscriptions: new Set(), queue: [] };
          peer.subscriptionsAtConnect = [...session.subscriptions];
          session.peer = peer;
          sessions.set(peer.clientId, session);
          peers.push(peer);
          peer.events.push("connack");
          const queued = session.queue.map((value) => {
            peer.events.push(`publish:${value.payload}`);
            const packet = publication(value);
            value.sent = true;
            return packet;
          });
          // Flush retained session traffic immediately after CONNACK, before a
          // newly constructed adapter can issue its own SUBSCRIBE request.
          socket.write(
            Buffer.concat([
              Buffer.from([0x20, 2, peer.sessionPresent ? 1 : 0, 0]),
              ...queued,
            ]),
          );
        } else if (command === 8 && session) {
          peer.events.push("subscribe");
          let index = 2;
          const grants: number[] = [];
          while (index < payload.length) {
            const size = payload.readUInt16BE(index);
            index += 2;
            session.subscriptions.add(
              payload.subarray(index, index + size).toString(),
            );
            index += size;
            grants.push(Math.min(payload[index++], 1));
          }
          socket.write(
            frame(0x90, Buffer.from([payload[0], payload[1], ...grants])),
          );
        } else if (command === 4 && session) {
          const id = payload.readUInt16BE(0);
          peer.events.push(`puback:${id}`);
          session.queue = session.queue.filter(
            (value) => value.packetId !== id,
          );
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
  if (!address || typeof address === "string") throw new Error("Missing port");
  const account = (
    id = "persistent-account",
    fields: Record<string, unknown> = {},
  ): ChannelAccount => ({
    id,
    name: "MQTT session fixture",
    kind: "mqtt",
    projectId: "project",
    enabled: true,
    fields: {
      host: "127.0.0.1",
      port: address.port,
      transport: "mqtt",
      tls_enabled: false,
      qos: 1,
      clean_session: false,
      ...fields,
    },
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium",
    },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  });
  const publish = (topic: string, payload: string) => {
    for (const session of sessions.values()) {
      if (![...session.subscriptions].some((filter) => matches(filter, topic)))
        continue;
      const value = { topic, payload, packetId: packetId++, sent: false };
      session.queue.push(value);
      if (session.peer) {
        session.peer.events.push(`publish:${payload}`);
        session.peer.socket.write(publication(value));
        value.sent = true;
      }
    }
  };
  return { peers, sessions, account, publish };
}

async function open(account: ChannelAccount) {
  const received: ChannelMessage[] = [];
  const adapter = createMqttAdapter(account, {
    signal: new AbortController().signal,
    status: () => {},
    receive: async (message) => {
      received.push(message);
    },
  });
  cleanups.push(() => adapter.stop());
  await adapter.start();
  return { adapter, received };
}

async function workerFile() {
  const directory = await mkdtemp(join(tmpdir(), "yomni-mqtt-session-worker-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "worker.cjs");
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      contents: `
        import { createMqttAdapter } from "../src/adapters/mqtt";
        async function main() {
          const adapter = createMqttAdapter(JSON.parse(process.argv[2]), {
            signal: new AbortController().signal,
            status() {},
            async receive(message) { process.send({ kind: "received", message }); },
          });
          process.on("message", async () => {
            await adapter.stop();
            process.exit(0);
          });
          await adapter.start();
          process.send({ kind: "ready" });
        }
        main().catch(error => { console.error(error); process.exit(1); });
      `,
    },
    outfile: file,
    platform: "node",
    format: "cjs",
    bundle: true,
    packages: "external",
    // This worker runs outside the workspace. Resolve lazy imports through
    // the same package-bound require as its other external dependencies.
    supported: { "dynamic-import": false },
    banner: {
      js: `require = require("node:module").createRequire(${JSON.stringify(fileURLToPath(new URL("../package.json", import.meta.url)))});`,
    },
    logLevel: "silent",
  });
  return file;
}

async function openWorker(file: string, account: ChannelAccount) {
  const child = fork(file, [JSON.stringify(account)], {
    execArgv: [],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    windowsHide: true,
  });
  let error = "";
  child.stderr?.on("data", (chunk) => (error += chunk));
  const messages: { kind: string; message: ChannelMessage }[] = [];
  child.on("message", (value) =>
    messages.push(value as (typeof messages)[number]),
  );
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.send("stop");
    await exited;
  };
  cleanups.push(stop);
  await vi.waitFor(() => {
    expect(child.exitCode, error).toBe(null);
    expect(
      messages.some((value) => value.kind === "ready"),
      error,
    ).toBe(true);
  });
  return { child, messages, stop };
}

describe("MQTT persistent client identity", () => {
  it("restores broker subscriptions and offline QoS messages after adapter reconstruction", async () => {
    const value = await broker();
    const account = value.account();
    const first = await open(account);
    const original = value.peers[0];
    await first.adapter.stop();
    await vi.waitFor(() => expect(original.closed).toBe(true));
    value.publish(
      "devices/robot/in",
      "queued during reconnect or account save",
    );
    expect(value.sessions.get(original.clientId)?.queue).toHaveLength(1);
    const saved = JSON.parse(JSON.stringify(account)) as ChannelAccount;
    saved.name = "Renamed account";
    saved.showThinking = true;
    const second = await open(saved);
    await vi.waitFor(() =>
      expect(second.received.map((message) => message.text)).toEqual([
        "queued during reconnect or account save",
      ]),
    );
    const resumed = value.peers[1];
    expect(resumed.clientId).toBe(original.clientId);
    expect(resumed.sessionPresent).toBe(true);
    expect(resumed.subscriptionsAtConnect).toEqual(["devices/+/in"]);
    expect(
      resumed.events.indexOf("publish:queued during reconnect or account save"),
    ).toBeLessThan(resumed.events.indexOf("subscribe"));
    await vi.waitFor(() =>
      expect(value.sessions.get(original.clientId)?.queue).toHaveLength(0),
    );
  });

  it("restores the same broker session when a new operating-system process starts", async () => {
    const value = await broker();
    const file = await workerFile();
    const account = value.account("process-restart-account");
    const first = await openWorker(file, account);
    const original = value.peers[0];
    await first.stop();
    await vi.waitFor(() => expect(original.closed).toBe(true));
    value.publish("devices/robot/in", "queued while the process was stopped");
    const second = await openWorker(file, JSON.parse(JSON.stringify(account)));
    expect(second.child.pid).not.toBe(first.child.pid);
    await vi.waitFor(() =>
      expect(
        second.messages
          .filter((message) => message.kind === "received")
          .map(({ message }) => message.text),
      ).toEqual(["queued while the process was stopped"]),
    );
    expect(value.peers[1].clientId).toBe(original.clientId);
    expect(value.peers[1].sessionPresent).toBe(true);
    expect(value.peers[1].subscriptionsAtConnect).toEqual(["devices/+/in"]);
  });

  it.each([undefined, true])(
    "keeps clean_session=%s ephemeral even with a stable formal identity",
    async (clean_session) => {
      const value = await broker();
      const account = value.account("clean-account", { clean_session });
      const first = await open(account);
      const original = value.peers[0];
      expect(original.clean).toBe(true);
      await first.adapter.stop();
      await vi.waitFor(() => expect(original.closed).toBe(true));
      expect(value.sessions.has(original.clientId)).toBe(false);
      value.publish("devices/robot/in", "must not queue for clean sessions");
      const second = await open(account);
      expect(value.peers[1].clientId).toBe(original.clientId);
      expect(value.peers[1].sessionPresent).toBe(false);
      expect(value.peers[1].subscriptionsAtConnect).toEqual([]);
      expect(second.received).toEqual([]);
    },
  );

  it("isolates repeated clean probes from the live persistent connection", async () => {
    const value = await broker();
    const formal = await open(value.account());
    const original = value.peers[0];
    await formal.adapter.probe();
    await formal.adapter.probe();
    await vi.waitFor(() =>
      expect(value.peers.slice(1).every((peer) => peer.closed)).toBe(true),
    );
    expect(value.peers).toHaveLength(3);
    expect(new Set(value.peers.map((peer) => peer.clientId)).size).toBe(3);
    expect(value.peers.slice(1).map((peer) => peer.clean)).toEqual([
      true,
      true,
    ]);
    expect(original.closed).toBe(false);
    expect([...value.sessions.keys()]).toEqual([original.clientId]);
    value.publish("devices/robot/in", "still connected after probing");
    await vi.waitFor(() => expect(formal.received).toHaveLength(1));
    expect(formal.received[0].text).toBe("still connected after probing");
  });

  it("uses bounded alphanumeric identities and isolates accounts with a shared prefix", async () => {
    const value = await broker();
    const first = await open(
      value.account(`${"a".repeat(80)}-first`, {
        subscribe_topic: "devices/first/in",
      }),
    );
    const second = await open(
      value.account(`${"a".repeat(80)}-second`, {
        subscribe_topic: "devices/second/in",
      }),
    );
    expect(new Set(value.peers.map((peer) => peer.clientId)).size).toBe(2);
    for (const peer of value.peers)
      expect(peer.clientId).toMatch(/^[a-z0-9]{23}$/i);
    value.publish("devices/first/in", "first account only");
    value.publish("devices/second/in", "second account only");
    await vi.waitFor(() => {
      expect(first.received.map((message) => message.text)).toEqual([
        "first account only",
      ]);
      expect(second.received.map((message) => message.text)).toEqual([
        "second account only",
      ]);
    });
  });
});
