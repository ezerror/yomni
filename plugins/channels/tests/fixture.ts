import { ChannelStore } from "../src/store";
import { ChannelRuntime } from "../src/runtime";
import { channelsUi } from "../src/ui";
import {
  CHANNEL_KINDS,
  type ChannelAdapterFactory,
  type ChannelKind,
} from "../src/types";
export async function createFixture(
  path: string,
  changed: () => void,
  signal: AbortSignal,
) {
  const store = new ChannelStore(path, {
    protect: async (text) => Buffer.from(text).toString("base64"),
    unprotect: async (text) => Buffer.from(text, "base64").toString(),
  });
  await store.initialize();
  const profile = {
    profileId: "local",
    name: "Local models",
    models: ["Assistant"],
    efforts: { Assistant: ["low", "medium", "high"] as const },
  };
  const factory: ChannelAdapterFactory = (_account, host) => ({
    start: async () => host.status("connected"),
    stop: async () => {},
    probe: async () => {},
    send: async () => {},
    setup: async (request) => ({
      status:
        request.action === "cancel"
          ? "cancelled"
          : request.action === "poll"
            ? "success"
            : "pending",
      qrUrl: "https://example.test/qr",
      token: "fixture-setup",
      ...(request.action === "poll"
        ? { fields: { token: "fixture-token", bot_uin: "fixture" } }
        : {}),
    }),
  });
  const runtime = new ChannelRuntime(
    store,
    {
      projects: async () => [
        { id: "default", name: "Yomni" },
        { id: "work", name: "Work" },
      ],
      options: async () => ({
        models: [profile as any],
        executors: {
          items: [
            {
              id: "research",
              name: "Research assistant",
              kind: "agent",
              reference: { source: "fixture", id: "research" },
            },
          ],
        },
      }),
      create: async () => "fixture-session",
      start: async () => ({ runId: "run" }),
      snapshot: async () => ({ status: "completed", text: "Fixture reply" }),
      stop: async () => {},
      respond: async () => {},
    },
    Object.fromEntries(CHANNEL_KINDS.map((kind) => [kind, factory])) as Record<
      ChannelKind,
      ChannelAdapterFactory
    >,
    signal,
    changed,
  );
  const account = await store.save({
    id: "",
    kind: "telegram",
    name: "Team assistant",
    enabled: true,
    projectId: "default",
    selection: {
      profileId: "local",
      model: "Assistant",
      reasoningEffort: "medium",
    },
    responseMode: "stream",
    showThinking: false,
    showToolHints: false,
    fields: {
      bot_token: "this-token-must-never-reach-the-page",
      group_activation: "always",
    },
  });
  await runtime.initialize();
  await store.saveRoute({
    key: "fixture",
    accountId: account.id,
    conversationId: "external",
    projectId: "default",
    sessionId: "fixture-session",
    updatedAt: Date.now(),
    lastOutcome: "completed",
  });
  return { ui: channelsUi(runtime)[0]!, runtime };
}
