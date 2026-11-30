import { expect, it, vi } from "vitest";
import type {
  ChatMessage,
  ConversationUserMessageSearchInput,
  ConversationUserMessageSearchPage,
  PluginContext,
  PluginManifest,
  ServiceCallContext,
} from "@yomni/contracts";
import { conversationOperations } from "../src/operations";

const sessionId = "11111111-1111-4111-8111-111111111111";
const otherSessionId = "22222222-2222-4222-8222-222222222222";
const projectId = "question-project";
const createdAt = "2026-12-01T00:00:00Z";
const message = (
  id: string,
  content: string,
  patch: Partial<ChatMessage> = {},
): ChatMessage => ({ id, content, role: "user", createdAt, ...patch });

function fixture(messages: readonly ChatMessage[], extra: object = {}) {
  const conversation = { id: sessionId, projectId, messages, ...extra };
  const get = vi.fn(
    async (_method: string, _input: unknown, _scope: unknown) => conversation,
  );
  const project = vi.fn(async () => ({ id: projectId }));
  const signal = new AbortController().signal;
  const activation = {
    signal,
    services: { workflowQuery: { call: get }, projects: { call: project } },
  } as unknown as PluginContext;
  const context: ServiceCallContext = {
    caller: "example.session-search",
    depth: 1,
    sessionId,
    projectId,
    signal,
    callerAuthority: {
      pluginId: "example.session-search",
      grantedPermissions: ["yomni.app-conversations.read"],
      manifest: {} as PluginManifest,
      signal,
      readOnly: true,
      available: () => true,
    },
  };
  const catalog =
    conversationOperations(activation).services![
      "yomni.app-conversations.catalog"
    ]!;
  const operation = catalog.methods.searchUserMessages!;
  const search = async (
    input: ConversationUserMessageSearchInput,
    scope: ServiceCallContext = context,
  ): Promise<ConversationUserMessageSearchPage> =>
    (await operation.call(input, scope)) as ConversationUserMessageSearchPage;
  return { search, get, project, context };
}

it("finds an old authored prompt through the actual search service without the global index", async () => {
  const f = fixture(
    [
      message("parent", "inherited Needle"),
      message("old", "旧问题 NeedLE"),
      ...Array.from({ length: 2_000 }, (_, index) =>
        message(`tool-${index}`, "Needle in tool output", { role: "tool" }),
      ),
      message("answer", "Needle in assistant answer", { role: "assistant" }),
      message("generated", "Needle in an internal report", {
        delegationReport: {} as NonNullable<ChatMessage["delegationReport"]>,
      }),
      message("setup", "Needle in a setup placeholder", {
        setupActivity: {} as NonNullable<ChatMessage["setupActivity"]>,
      }),
      message("compiled", "New prompt\n\nNeedle in compiled model context", {
        contextMode: "compiled",
        contextInput: "New prompt",
      }),
    ],
    {
      sideConversation: { inheritedMessageCount: 1 },
      pendingInputs: [message("queued", "Needle in a queued input")],
    },
  );

  expect(await f.search({ sessionId, query: "  needle  " })).toEqual({
    hits: [{ messageId: "old", excerpt: "旧问题 NeedLE", createdAt }],
  });
  expect(f.get).toHaveBeenCalledExactlyOnceWith(
    "get",
    { args: [sessionId] },
    expect.objectContaining({ sessionId, projectId }),
  );
  expect(f.project).toHaveBeenCalledExactlyOnceWith(
    "get",
    { id: projectId },
    expect.objectContaining({ projectId }),
  );
  expect(
    (await f.search({ sessionId, query: "" })).hits.map((hit) => hit.excerpt),
  ).toEqual(["New prompt", "旧问题 NeedLE"]);
});

it("returns bounded excerpts in history order with a continuation offset", async () => {
  const f = fixture(
    Array.from({ length: 16 }, (_, index) => [
      message(
        `user-${index}`,
        `${"before ".repeat(100)} find ${index} ${"after ".repeat(100)}`,
      ),
      message(`tool-${index}`, "find in a tool", { role: "tool" }),
    ]).flat(),
  );
  const first = await f.search({ sessionId, query: "find" });
  expect(first.hits).toHaveLength(12);
  expect(first.hits[0]).toMatchObject({
    messageId: "user-15",
    excerpt: expect.stringContaining("find 15"),
  });
  expect(first.hits.every((hit) => hit.excerpt.length <= 240)).toBe(true);
  expect(first.nextOffset).toBeDefined();
  const second = await f.search({
    sessionId,
    query: "find",
    offset: first.nextOffset!,
  });
  expect(second.nextOffset).toBeUndefined();
  expect(second.hits.map((hit) => hit.messageId)).toEqual([
    "user-3",
    "user-2",
    "user-1",
    "user-0",
  ]);
});

it("requires the captured session and matching project and never searches deleted records", async () => {
  const f = fixture([message("private", "private input")]);
  const input = { sessionId, query: "private" };
  await expect(
    f.search({ ...input, sessionId: otherSessionId }),
  ).rejects.toThrow("Conversation scope mismatch");
  const { sessionId: _sessionId, ...unboundSession } = f.context;
  await expect(f.search(input, unboundSession)).rejects.toThrow(
    "Conversation scope mismatch",
  );
  expect(f.get).not.toHaveBeenCalled();
  await expect(
    f.search(input, { ...f.context, projectId: "other" }),
  ).rejects.toThrow("Project scope mismatch");
  const { projectId: _projectId, ...independentScope } = f.context;
  await expect(f.search(input, independentScope)).rejects.toThrow(
    "Project scope mismatch",
  );
  expect(f.project).not.toHaveBeenCalled();
  await expect(
    fixture([], { deletedAt: createdAt }).search(input),
  ).rejects.toThrow("Conversation unavailable");
  expect(
    await fixture([message("private", "private input")], {
      projectId: undefined,
    }).search(input, independentScope),
  ).toMatchObject({
    hits: [{ messageId: "private" }],
  });
});

it("checks the query and read grant before fetching records and honours cancellation", async () => {
  const f = fixture([message("prompt", "needle")]);
  await expect(
    f.search({ sessionId, query: "q".repeat(201) }),
  ).rejects.toThrow();
  await expect(
    f.search({ sessionId, query: "needle", offset: -1 }),
  ).rejects.toThrow();
  await expect(
    f.search(
      { sessionId, query: "needle" },
      {
        ...f.context,
        callerAuthority: {
          ...f.context.callerAuthority!,
          grantedPermissions: [],
        },
      },
    ),
  ).rejects.toMatchObject({ code: "PERMISSION" });
  expect(f.get).not.toHaveBeenCalled();

  const controller = new AbortController();
  f.get.mockImplementationOnce(async () => {
    controller.abort();
    return {
      id: sessionId,
      projectId,
      messages: [message("prompt", "needle")],
    };
  });
  await expect(
    f.search(
      { sessionId, query: "needle" },
      {
        ...f.context,
        signal: controller.signal,
      },
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(f.project).not.toHaveBeenCalled();
});
