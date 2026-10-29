import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMqttAdapter } from "../src/adapters/mqtt";
import type { ChannelAccount } from "../src/types";

const mqtt = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("mqtt", () => mqtt);

beforeEach(() => {
  mqtt.connect.mockReset();
  mqtt.connect.mockImplementation(() => {
    const client = new EventEmitter();
    return Object.assign(client, {
      connect: () => client.emit("connect"),
      endAsync: async () => {
        client.emit("end");
      },
    });
  });
});

async function probe(fields: Record<string, unknown>) {
  const account: ChannelAccount = {
    id: "tls-fixture",
    name: "MQTT",
    kind: "mqtt",
    projectId: "default",
    enabled: true,
    fields: { host: "broker.test", ...fields },
    selection: { profileId: "local", model: "test", reasoningEffort: "medium" },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  };
  const adapter = createMqttAdapter(account, {
    signal: new AbortController().signal,
    status: () => {},
    receive: async () => {},
  });
  try {
    await adapter.probe();
    return mqtt.connect.mock.calls[0] as [string, Record<string, unknown>];
  } finally {
    await adapter.stop();
  }
}

describe("MQTT adapter connection protocol", () => {
  it.each([
    ["mqtt", true, "mqtts:", "8883"],
    ["mqtts", false, "mqtt:", "1883"],
    ["ws", true, "wss:", "443"],
    ["wss", false, "ws:", "80"],
    ["tcp", true, "mqtts:", "8883"],
    ["tcp", false, "mqtt:", "1883"],
    ["websockets", true, "wss:", "443"],
    ["websockets", false, "ws:", "80"],
  ] as const)(
    "%s with TLS=%s connects using %s",
    async (transport, tls_enabled, protocol, port) => {
      const [address] = await probe({ transport, tls_enabled });
      const url = new URL(address);
      expect(url.protocol).toBe(protocol);
      expect(
        url.port ||
          (protocol === "wss:" ? "443" : protocol === "ws:" ? "80" : ""),
      ).toBe(port);
    },
  );

  it.each(["mqtt", "mqtts", "ws", "wss", "tcp", "websockets"])(
    "keeps the visible TLS default enabled for %s",
    async (transport) => {
      const [address] = await probe({ transport });
      expect(new URL(address).protocol).toBe(
        ["ws", "wss", "websockets"].includes(transport) ? "wss:" : "mqtts:",
      );
    },
  );

  it.each([
    ["mqtt://broker.test:1884", true, "mqtts:"],
    ["mqtts://broker.test:8884", false, "mqtt:"],
    ["ws://broker.test:8080/mqtt?region=local", true, "wss:"],
    ["wss://broker.test:8443/mqtt?region=local", false, "ws:"],
  ] as const)(
    "applies explicit broker URL %s with TLS=%s",
    async (host, tls_enabled, protocol) => {
      const [address] = await probe({ host, tls_enabled });
      const original = new URL(host),
        resolved = new URL(address);
      expect(resolved.protocol).toBe(protocol);
      expect(resolved.hostname).toBe(original.hostname);
      expect(resolved.port).toBe(original.port);
      expect(resolved.pathname).toBe(original.pathname);
      expect(resolved.search).toBe(original.search);
    },
  );

  it("preserves an explicit port when upgrading the protocol and attaches CA data only for TLS", async () => {
    const [address, options] = await probe({
      transport: "mqtt",
      tls_enabled: true,
      port: 9443,
      tls_ca_pem: "fixture CA",
    });
    expect(new URL(address).protocol).toBe("mqtts:");
    expect(new URL(address).port).toBe("9443");
    expect(options.ca).toBe("fixture CA");
    mqtt.connect.mockClear();
    const [plain, plainOptions] = await probe({
      transport: "mqtts",
      tls_enabled: false,
      tls_ca_pem: "fixture CA",
    });
    expect(new URL(plain).protocol).toBe("mqtt:");
    expect(plainOptions).not.toHaveProperty("ca");
  });

  it("preserves explicit default-scheme ports while the transport field selects a different wire family", async () => {
    const [address] = await probe({
      host: "ws://broker.test:80/mqtt?region=local",
      transport: "tcp",
      tls_enabled: true,
      port: 9999,
    });
    const url = new URL(address);
    expect(url.protocol).toBe("mqtts:");
    expect(url.port).toBe("80");
    expect(url.pathname).toBe("/mqtt");
    expect(url.search).toBe("?region=local");
  });

  it.each([0, -1, 65536, "invalid"])(
    "rejects invalid broker port %s before dialing",
    async (port) => {
      await expect(probe({ port })).rejects.toThrow("broker port");
      expect(mqtt.connect).not.toHaveBeenCalled();
    },
  );
});
