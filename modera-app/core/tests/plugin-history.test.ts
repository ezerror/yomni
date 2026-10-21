import { expect, it } from "vitest";
import type {
  Conversation,
  PluginHistoryApi,
  SessionId,
} from "@modera/contracts";
import { ToolRegistry } from "@modera/agent-host";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { PluginHistoryService } from "../apps/desktop/src/main/services/plugin-history-service";

const id = "11111111-1111-4111-8111-111111111111" as SessionId;
const other = "22222222-2222-4222-8222-222222222222" as SessionId;
const context = {
  projectId: "p",
  sessionId: "current",
  runId: "r",
  signal: new AbortController().signal,
};
const conversation = (
  sessionId: SessionId,
  projectId: string,
  content: string,
): Conversation => ({
  id: sessionId,
  projectId,
  title: "history",
  createdAt: "2026-09-14",
  updatedAt: "2026-09-14",
  messages: [
    {
      id: "u",
      role: "user",
      content,
      createdAt: "2026-09-14",
      thinking: "private reasoning",
    },
  ],
});

it("exports durable question-bound outcomes without exposing private run content", async () => {
  const value = conversation(id, "p", "Question");
  const { history } = setup([
    {
      ...value,
      run: {
        version: 1,
        runId: "run" as import("@modera/contracts").RunId,
        startMessageId: "u",
        status: "cancelled",
        phase: "model",
        startedAt: "now",
        updatedAt: "now",
        error: "PRIVATE_ERROR",
        thinking: "PRIVATE_THOUGHT",
      },
      messages: [
        ...value.messages,
        {
          id: "a",
          role: "assistant",
          content: "Partial",
          createdAt: "now",
          outcome: "cancelled",
        },
      ],
    },
  ]);
  const result = (await history.execute(
    { action: "conversation", sessionId: id },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(result.run).toEqual({ startMessageId: "u", status: "cancelled" });
  expect(result.messages[1]?.outcome).toBe("cancelled");
  expect(JSON.stringify(result)).not.toContain("PRIVATE_");
  await expect(
    history.execute(
      { action: "conversation", sessionId: id },
      { ...context, projectId: "other" },
    ),
  ).rejects.toThrow("unavailable");
});
function setup(values: Conversation[]) {
  const records = new Map(values.map((value) => [value.id, value]));
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  return { records, history: new PluginHistoryService(service) };
}

it("exports original compiled input separately, redacted and explicitly bounded", async () => {
  const value = conversation(
    id,
    "p",
    "Question\n\n[Context: parent]\nEvidence",
  );
  const { history } = setup([
    {
      ...value,
      messages: [
        {
          ...value.messages[0]!,
          contextMode: "compiled",
          contextInput: "Original question " + "x".repeat(4500),
        },
      ],
    },
  ]);
  const page = (await history.execute(
    { action: "conversation", sessionId: id },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(page.messages[0]?.text).toContain("[Context: parent]");
  expect(page.messages[0]?.inputText).toHaveLength(4000);
  expect(page.messages[0]?.inputText).toMatch(/^Original question/);
  expect(page.messages[0]?.inputTruncated).toBe(true);
});

it("exports exact native execution labels without role policy and invalidates identity-changing cursors", async () => {
  const value = conversation(id, "p", "x".repeat(4500));
  const metrics = {
    model: "actual-model",
    durationMs: 1,
    thinkingDurationMs: 0,
    thinkingTokens: 0,
    thinkingTokensEstimated: false,
    usage: { inputTokens: 1, outputTokens: 1 },
    usageSource: "provider" as const,
  };
  const role = {
    roleName: "Reviewer",
    prompt: "PRIVATE_ROLE",
    toolIds: ["private-tool"],
    selection: {
      profileId: "private-profile",
      model: "role-model",
      reasoningEffort: "none" as const,
    },
    limits: { maxSteps: 1, maxTokens: 1000, maxDurationMs: 1000 },
  };
  const { history, records } = setup([
    {
      ...value,
      delegateExecution: role,
      run: {
        version: 1,
        runId: "run" as import("@modera/contracts").RunId,
        startMessageId: "u",
        model: "startup-model",
        status: "completed",
        phase: "model",
        startedAt: "now",
        updatedAt: "now",
      },
      messages: [
        ...value.messages,
        {
          id: "a",
          role: "assistant",
          content: "y".repeat(4500),
          createdAt: "now",
          metrics,
        },
      ],
    },
  ]);
  const first = (await history.execute(
    { action: "conversation", sessionId: id },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(first.actor).toEqual({ name: "Reviewer", kind: "role" });
  expect(first.run).toEqual({
    startMessageId: "u",
    model: "startup-model",
    status: "completed",
  });
  const second = (await history.execute(
    { action: "conversation", sessionId: id, cursor: first.nextCursor! },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(second.messages.find((message) => message.id === "a")?.model).toBe(
    "actual-model",
  );
  const third = (await history.execute(
    { action: "conversation", sessionId: id, cursor: second.nextCursor! },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(third.messages[0]?.model).toBeUndefined();
  expect(JSON.stringify([first, second, third])).not.toMatch(
    /PRIVATE_ROLE|private-tool|private-profile|role-model/,
  );
  records.set(id, {
    ...records.get(id)!,
    delegateExecution: { ...role, roleName: "Changed" },
  });
  await expect(
    history.execute(
      { action: "conversation", sessionId: id, cursor: first.nextCursor! },
      context,
    ),
  ).rejects.toThrow("scope mismatch");
});

it("searches and reads only visible project messages", async () => {
  const { records, history } = setup([
    conversation(id, "p", "配置路径 config/runtime.toml"),
    conversation(other, "other", "配置路径 secret.toml"),
  ]);
  const result = (await history.execute(
    { action: "search", query: "配置路径" },
    context,
  )) as { matches: { sessionId: string; messageId: string }[] };
  expect(result.matches.map((item) => item.sessionId)).toEqual([id]);
  expect(
    await history.execute(
      {
        action: "read",
        sessionId: result.matches[0]!.sessionId,
        messageId: result.matches[0]!.messageId,
      },
      context,
    ),
  ).toMatchObject({ text: "配置路径 config/runtime.toml", nextOffset: null });
  await expect(
    history.execute(
      { action: "read", sessionId: other, messageId: "u" },
      context,
    ),
  ).rejects.toThrow("unavailable");
  expect(
    JSON.stringify(
      await history.execute(
        { action: "read", sessionId: id, messageId: "u" },
        context,
      ),
    ),
  ).not.toContain("private reasoning");
  records.set(id, { ...records.get(id)!, deletedAt: "now" });
  expect(
    await history.execute({ action: "search", query: "配置路径" }, context),
  ).toMatchObject({ matches: [] });
  await expect(
    history.execute({ action: "read", sessionId: id, messageId: "u" }, context),
  ).rejects.toThrow("unavailable");
});

it("pages search beyond 1000 messages and long reads without crossing project cursors", async () => {
  const value = conversation(id, "p", "unused");
  const { history } = setup([
    {
      ...value,
      messages: Array.from({ length: 1002 }, (_, index) => ({
        id: String(index),
        role: "user" as const,
        content: index === 0 ? "needle" + "x".repeat(4500) : "noise",
        createdAt: "2026-09-14",
      })),
    },
  ]);
  const page = (await history.execute(
    { action: "search", query: "needle" },
    context,
  )) as { nextCursor: string; matches: unknown[] };
  expect(page.matches).toEqual([]);
  const next = (await history.execute(
    { action: "search", query: "needle", cursor: page.nextCursor },
    context,
  )) as { matches: { messageId: string }[] };
  expect(next.matches[0]!.messageId).toBe("0");
  await expect(
    history.execute(
      { action: "search", query: "needle", cursor: page.nextCursor },
      { ...context, projectId: "other" },
    ),
  ).rejects.toThrow("cursor");
  const read = (await history.execute(
    { action: "read", sessionId: id, messageId: "0" },
    context,
  )) as { text: string; nextOffset: number };
  expect(read.text).toHaveLength(4000);
  expect(
    await history.execute(
      {
        action: "read",
        sessionId: id,
        messageId: "0",
        offset: read.nextOffset,
      },
      context,
    ),
  ).toMatchObject({ text: "x".repeat(506), nextOffset: null });
});

it("redacts recognized secrets and honors cancellation", async () => {
  const { history } = setup([
    conversation(id, "p", "token sk-" + "x".repeat(24)),
  ]);
  expect(
    await history.execute(
      { action: "read", sessionId: id, messageId: "u" },
      context,
    ),
  ).toMatchObject({ text: "token [REDACTED]" });
  await expect(
    history.execute(
      { action: "search", query: "token" },
      { ...context, signal: AbortSignal.abort() },
    ),
  ).rejects.toThrow();
});

it("exports scoped conversation parts with stable revision, redaction and tool identities, excluding system and thinking", async () => {
  const value = conversation(id, "p", "x".repeat(4500));
  const { history, records } = setup([
    {
      ...value,
      messages: [
        {
          id: "policy",
          role: "system",
          content: "PRIVATE_SYSTEM_POLICY",
          createdAt: "now",
        },
        value.messages[0]!,
        {
          id: "a",
          role: "assistant",
          content: "Called tool",
          createdAt: "now",
          thinking: "PRIVATE_THOUGHT",
          toolCalls: [
            {
              id: "call",
              name: "read",
              input: { nested: { token: "Bearer " + "x".repeat(24) } },
            },
          ],
        },
        {
          id: "t",
          role: "tool",
          content: "Result",
          createdAt: "now",
          toolCallId: "call",
        },
      ],
    },
    conversation(other, "other", "PRIVATE_OTHER_PROJECT"),
  ]);
  expect(
    await history.execute({ action: "conversations" }, context),
  ).toMatchObject({ conversations: [{ id }], nextCursor: null });
  const first = (await history.execute(
    { action: "conversation", sessionId: id },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(first.messages).toHaveLength(1);
  expect(first.messages[0]).toMatchObject({
    id: "u",
    offset: 0,
    nextOffset: 4000,
  });
  const second = (await history.execute(
    { action: "conversation", sessionId: id, cursor: first.nextCursor! },
    context,
  )) as import("@modera/contracts").HistoryConversationPage;
  expect(second.messages.map((message) => message.id)).toEqual(["u", "a", "t"]);
  expect(second.messages[0]?.text).toHaveLength(500);
  expect(second.messages[1]?.tools?.[0]?.input).toEqual({
    nested: { token: "[REDACTED]" },
  });
  expect(second.messages[2]?.toolCallId).toBe("call");
  expect(second.nextCursor).toBeNull();
  expect(second.revision).toBe(first.revision);
  expect(JSON.stringify([first, second])).not.toMatch(
    /PRIVATE_SYSTEM_POLICY|PRIVATE_THOUGHT/,
  );
  await expect(
    history.execute({ action: "conversation", sessionId: other }, context),
  ).rejects.toThrow("unavailable");
  await expect(
    history.execute(
      { action: "conversation", sessionId: other, cursor: first.nextCursor! },
      { ...context, projectId: "other" },
    ),
  ).rejects.toThrow("cursor");
  records.set(id, { ...records.get(id)!, messages: [] });
  await expect(
    history.execute(
      { action: "conversation", sessionId: id, cursor: first.nextCursor! },
      context,
    ),
  ).rejects.toThrow("restart");
});

it("rejects exports deleted or changed during the read rather than returning cached history", async () => {
  const value = conversation(id, "p", "secret history");
  for (const next of [null, { ...value, messages: [] }]) {
    let reads = 0;
    const history = new PluginHistoryService({
      list: async () => [value],
      get: async () => (++reads === 1 ? value : next),
    });
    await expect(
      history.execute({ action: "conversation", sessionId: id }, context),
    ).rejects.toThrow();
  }
});

it("drops hits deleted while searching and rejects stale pagination", async () => {
  let reads = 0;
  const value = conversation(id, "p", "needle");
  const history = new PluginHistoryService({
    list: async () => [value],
    get: async () => (++reads === 1 ? value : null),
  });
  expect(
    await history.execute({ action: "search", query: "needle" }, context),
  ).toMatchObject({ matches: [] });
  const stale = Buffer.from(
    JSON.stringify({
      projectId: "p",
      query: "needle",
      sessionId: id,
      updatedAt: "old",
      messageIndex: 0,
    }),
  ).toString("base64url");
  await expect(
    history.execute(
      { action: "search", query: "needle", cursor: stale },
      context,
    ),
  ).rejects.toThrow("restart");
});

it("exposes history only with permission and revokes retained handles on disable", async () => {
  for (const permitted of [false, true]) {
    let api: PluginHistoryApi | undefined;
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "unused",
      undefined,
      undefined,
      undefined,
      undefined,
      { execute: async () => ({ matches: [] }) },
    );
    runtime.add({
      manifest: {
        declarations: {},
        apiVersion: 1,
        id: "test.history",
        name: "history",
        version: "1",
        main: "index.cjs",
        permissions: permitted ? ["pal.history.read"] : [],
      },
      load: async () => ({
        activate: async (host) => {
          api = host.history;
        },
      }),
    });
    await runtime.reconcile(new Set(["test.history"]));
    if (permitted)
      expect(
        await api!.execute({ action: "search", query: "x" }, context),
      ).toEqual({ matches: [] });
    else expect(api).toBeUndefined();
    await runtime.close();
    if (permitted)
      await expect(
        api!.execute({ action: "search", query: "x" }, context),
      ).rejects.toThrow();
  }
});
