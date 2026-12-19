import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTelegramMessage } from "../src/adapters/telegram";
import { ChannelRuntime, type ChannelRuntimePorts } from "../src/runtime";
import { ChannelStore, routeKey } from "../src/store";
import {
  CHANNEL_KINDS,
  type ChannelAdapterFactory,
  type ChannelKind,
  type ChannelReply,
} from "../src/types";

let nextUpdate = 0;
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function update(
  text: string,
  options: {
    chat?: "private" | "group" | "supergroup";
    caption?: boolean;
    edited?: boolean;
    entities?: { type: string; offset: number; length: number }[];
    replyToBot?: boolean;
  } = {},
) {
  const id = ++nextUpdate;
  return {
    update_id: id,
    [options.edited ? "edited_message" : "message"]: {
      message_id: id,
      chat: {
        id: options.chat === "private" ? 42 : -100,
        type: options.chat ?? "supergroup",
      },
      from: { id: 42, first_name: "Alice" },
      ...(options.caption
        ? { caption: text, caption_entities: options.entities }
        : { text, entities: options.entities }),
      ...(options.replyToBot
        ? { reply_to_message: { from: { is_bot: true } } }
        : {}),
    },
  };
}

describe("Telegram addressed command parsing", () => {
  it.each(["stop", "new", "reset", "help", "status"])(
    "normalizes /%s for the current bot without requiring entity metadata",
    (command) => {
      const message = parseTelegramMessage(
        update(`/${command}@PaL_BoT`),
        "yomni_bot",
      );
      expect(message?.text).toBe(`/${command}`);
      expect(message?.mentioned).toBe(true);
    },
  );
  it("preserves all parameters and ordinary body mentions", () => {
    const text = "/answer@YOMNI_BOT abc123  1,2\nkeep @yomni_bot and @other_bot";
    const message = parseTelegramMessage(
      update(text, {
        entities: [
          { type: "bot_command", offset: 0, length: "/answer@YOMNI_BOT".length },
        ],
      }),
      "yomni_bot",
    );
    expect(message?.text).toBe(
      "/answer abc123  1,2\nkeep @yomni_bot and @other_bot",
    );
    const prose = "Please explain /stop@yomni_bot and notify @yomni_bot.";
    expect(parseTelegramMessage(update(prose), "yomni_bot")?.text).toBe(prose);
  });
  it("applies the same leading-command rule to edited media captions", () => {
    const caption = "/approve@YOMNI_BOT a1b2c3 2";
    const message = parseTelegramMessage(
      update(caption, {
        caption: true,
        edited: true,
        entities: [
          { type: "bot_command", offset: 0, length: "/approve@YOMNI_BOT".length },
        ],
      }),
      "yomni_bot",
    );
    expect(message?.text).toBe("/approve a1b2c3 2");
    expect(message?.mentioned).toBe(true);
  });
  it.each(["private", "group", "supergroup"] as const)(
    "ignores commands addressed to another bot in %s chats even when this bot is also mentioned or replied to",
    (chat) => {
      expect(
        parseTelegramMessage(
          update("/stop@other_bot @yomni_bot", { chat, replyToBot: true }),
          "yomni_bot",
        ),
      ).toBeUndefined();
      expect(
        parseTelegramMessage(update("/new@yomni_bot_extra", { chat }), "yomni_bot"),
      ).toBeUndefined();
    },
  );
  it("does not assume an addressed command belongs to a bot whose username is unknown", () => {
    expect(
      parseTelegramMessage(update("/stop@yomni_bot", { chat: "private" })),
    ).toBeUndefined();
    expect(
      parseTelegramMessage(update("/stop", { chat: "private" }))?.text,
    ).toBe("/stop");
    expect(
      parseTelegramMessage(update("Hello", { chat: "private" }))?.text,
    ).toBe("Hello");
  });
  it("keeps an unaddressed command's arguments and a private message's normal mention intact", () => {
    expect(
      parseTelegramMessage(
        update("/answer abc  text", { chat: "private" }),
        "yomni_bot",
      )?.text,
    ).toBe("/answer abc  text");
    expect(
      parseTelegramMessage(
        update("Contact @yomni_bot", { chat: "private" }),
        "yomni_bot",
      )?.text,
    ).toBe("Contact @yomni_bot");
  });
});

async function runtimeFixture() {
  const directory = await mkdtemp(join(tmpdir(), "yomni-telegram-commands-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new ChannelStore(join(directory, "channels.json"), {
    protect: async (value) => Buffer.from(value).toString("base64"),
    unprotect: async (value) => Buffer.from(value, "base64").toString(),
  });
  await store.initialize();
  const account = await store.save({
    id: "",
    kind: "telegram",
    name: "Telegram",
    enabled: true,
    projectId: "project",
    selection: {
      profileId: "fixture",
      model: "fixture",
      reasoningEffort: "medium",
    },
    fields: { bot_token: "fixture-token", group_activation: "always" },
    responseMode: "invoke",
    showThinking: false,
    showToolHints: false,
  });
  const stops: unknown[][] = [],
    starts: { sessionId: string; text: string }[] = [],
    replies: ChannelReply[] = [];
  let creates = 0;
  const ports: ChannelRuntimePorts = {
    projects: async () => [],
    options: async () => ({ models: [] }),
    create: async () => `session-${++creates}`,
    start: async (_account, sessionId, text) => {
      starts.push({ sessionId, text });
      return { runId: "new-run" };
    },
    snapshot: async () => ({
      status: "completed",
      runId: "new-run",
      text: "Reply",
    }),
    stop: async (...args) => {
      stops.push(args);
    },
    respond: async () => {},
  };
  const factory: ChannelAdapterFactory = (_account, host) => ({
    start: async () => host.status("connected"),
    stop: async () => {},
    probe: async () => {},
    send: async (_message, reply) => {
      replies.push(reply);
    },
  });
  const controller = new AbortController();
  const runtime = new ChannelRuntime(
    store,
    ports,
    Object.fromEntries(CHANNEL_KINDS.map((kind) => [kind, factory])) as Record<
      ChannelKind,
      ChannelAdapterFactory
    >,
    controller.signal,
  );
  await runtime.initialize();
  cleanups.push(() => runtime.shutdown());
  const receive = async (raw: ReturnType<typeof update>) => {
    const message = parseTelegramMessage(raw, "yomni_bot");
    if (message) await runtime.receive(account, message);
    await runtime.drain();
  };
  return { store, account, runtime, starts, stops, replies, receive };
}
describe("Telegram commands through ChannelRuntime", () => {
  it("/stop@bot stops the exact existing run and never dispatches a model input", async () => {
    const { store, account, receive, starts, stops, replies } =
      await runtimeFixture();
    const raw = update("/stop@YOMNI_BOT");
    const parsed = parseTelegramMessage(raw, "yomni_bot")!;
    await store.saveRoute({
      key: routeKey(account.id, parsed),
      accountId: account.id,
      conversationId: parsed.conversationId,
      projectId: account.projectId,
      sessionId: "existing-session",
      activeRunId: "exact-owned-run",
      updatedAt: Date.now(),
    });
    await receive(raw);
    expect(stops).toEqual([["project", "existing-session", "exact-owned-run"]]);
    expect(starts).toEqual([]);
    expect(replies.at(-1)?.text).toBe("Stopped.");
  });
  it("/new@bot replaces its conversation before the next ordinary model message", async () => {
    const { store, account, receive, starts, stops } = await runtimeFixture();
    await receive(update("Hello @yomni_bot"));
    const first = (await store.routes())[0]!;
    await receive(update("/new@yomni_bot"));
    expect(await store.routes()).toEqual([]);
    expect(starts).toHaveLength(1);
    expect(stops.at(-1)).toEqual([
      account.projectId,
      first.sessionId,
      undefined,
    ]);
    await receive(update("Next @yomni_bot"));
    expect(starts).toEqual([
      { sessionId: "session-1", text: "Hello @yomni_bot" },
      { sessionId: "session-2", text: "Next @yomni_bot" },
    ]);
  });
  it("never forwards another bot's command, including when group delivery is configured for every message", async () => {
    const { receive, starts, stops, replies } = await runtimeFixture();
    await receive(update("/stop@other_bot @yomni_bot"));
    await receive(update("/new@other_bot", { chat: "private" }));
    expect(starts).toEqual([]);
    expect(stops).toEqual([]);
    expect(replies).toEqual([]);
  });
});
