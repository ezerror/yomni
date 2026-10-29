import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { normalizeFields } from "../src/catalog";
import { ChannelStore } from "../src/store";
import { createDiscordAdapter } from "../src/adapters/discord";
import type { ChannelAccount, ChannelMessage } from "../src/types";

afterEach(() => vi.unstubAllGlobals());

const account = (fields: Record<string, unknown>): ChannelAccount => ({
  id: "discord-defaults",
  name: "Discord",
  kind: "discord",
  enabled: true,
  projectId: "default",
  fields,
  selection: { profileId: "local", model: "test", reasoningEffort: "medium" },
  responseMode: "stream",
  showThinking: false,
  showToolHints: false,
});

describe("credential boolean defaults", () => {
  it("persists Discord's visible default and retains an explicit restriction after reopening", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pal-channel-defaults-"));
    const path = join(directory, "channels.json");
    const codec = {
      protect: async (value: string) => value,
      unprotect: async (value: string) => value,
    };
    try {
      const store = new ChannelStore(path, codec);
      await store.initialize();
      const saved = await store.save(account({ bot_token: "fixture-token" }));
      expect(saved.fields.allow_all_channels).toBe(true);
      const reopened = new ChannelStore(path, codec);
      await reopened.initialize();
      expect(
        (await reopened.publicAccounts())[0]?.fields.allow_all_channels,
      ).toBe(true);
      await reopened.save({
        ...saved,
        fields: { allow_all_channels: false, allowed_channel_ids: ["allowed"] },
      });
      const final = new ChannelStore(path, codec);
      await final.initialize();
      expect((await final.accounts())[0]?.fields).toMatchObject({
        allow_all_channels: false,
        allowed_channel_ids: ["allowed"],
        bot_token: "fixture-token",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not replace MQTT's transport-dependent defaults or explicit false values", () => {
    expect(normalizeFields("mqtt", { transport: "mqtt" })).not.toHaveProperty(
      "tls_enabled",
    );
    expect(
      normalizeFields("mqtt", { tls_enabled: false, clean_session: false }),
    ).toMatchObject({ tls_enabled: false, clean_session: false });
  });
});

describe("Discord channel admission", () => {
  it.each([
    ["default", undefined, ["outside", "allowed"]],
    ["enabled", true, ["outside", "allowed"]],
    ["restricted", false, ["allowed"]],
  ] as const)(
    "uses the %s policy for actual gateway messages",
    async (_name, allowAll, expected) => {
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing fixture address");
      const received: ChannelMessage[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async (input) =>
            new Response(
              JSON.stringify(
                String(input).endsWith("/users/@me")
                  ? { id: "bot", bot: true }
                  : { url: `ws://127.0.0.1:${address.port}` },
              ),
              { headers: { "content-type": "application/json" } },
            ),
        ),
      );
      server.on("connection", (socket) => {
        socket.send(
          JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }),
        );
        socket.on("message", (raw) => {
          if (JSON.parse(raw.toString()).op !== 2) return;
          socket.send(
            JSON.stringify({
              op: 0,
              t: "READY",
              s: 1,
              d: { session_id: "fixture" },
            }),
          );
          for (const [index, channelId] of [
            "outside",
            "allowed",
            "sentinel",
          ].entries()) {
            socket.send(
              JSON.stringify({
                op: 0,
                t: "MESSAGE_CREATE",
                s: index + 2,
                d: {
                  id: channelId,
                  channel_id: channelId,
                  ...(channelId === "sentinel" ? {} : { guild_id: "guild" }),
                  author: {
                    id: channelId === "sentinel" ? "observer" : "user",
                  },
                  mentions: [{ id: "bot" }],
                  content: "<@bot> hello",
                },
              }),
            );
          }
        });
      });
      const adapter = createDiscordAdapter(
        account({
          bot_token: "fixture-token",
          allowed_channel_ids: ["allowed"],
          allowed_user_ids: ["observer"],
          ...(allowAll === undefined ? {} : { allow_all_channels: allowAll }),
        }),
        {
          signal: new AbortController().signal,
          receive: async (message) => {
            received.push(message);
          },
          status: () => {},
        },
      );
      try {
        await adapter.start();
        await vi.waitFor(() =>
          expect(received.some((message) => message.id === "sentinel")).toBe(
            true,
          ),
        );
        expect(
          received
            .filter((message) => message.group)
            .map((message) => message.conversationId),
        ).toEqual(expected);
      } finally {
        await adapter.stop();
        for (const socket of server.clients) socket.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
});
