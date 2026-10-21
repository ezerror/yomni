import { expect, test } from "vitest";
import { conversationViewState } from "../apps/desktop/src/renderer/src/features/chat/conversation-view-state";
import { conversationViewStateSchema } from "../apps/desktop/src/main/plugin-surfaces/policy";
import type { ChatMessage } from "@modera/contracts";
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";
import {
  conversationActor,
  displayMessageContent,
  displayModel,
} from "../apps/desktop/src/shared/conversation-identity";
import { messageMarkdown } from "../apps/desktop/src/renderer/src/features/chat/message-export";

const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
): ChatMessage => ({ id, role, content, createdAt: "2026-10-03" });

test("standard compiled user display and export retain original intent without changing execution history", () => {
  const user: ChatMessage = {
    ...message(
      "user",
      "user",
      "Original question\n\n[Context] internal model evidence",
    ),
    contextMode: "compiled",
    contextInput: "Original question",
  };
  const state = conversationViewState("session", [user]);
  expect(displayMessageContent(user)).toBe("Original question");
  expect(state.messages[0]!.text).toBe("Original question");
  expect(state.messages[0]!.truncated).toBeUndefined();
  expect(messageMarkdown(user)).toBe("Original question");
  expect(user.content).toContain("internal model evidence");
  expect(displayMessageContent({ ...user, contextInput: "" })).toBe("");
  expect(displayMessageContent({ ...user, role: "assistant" })).toBe(
    user.content,
  );
  expect(
    displayMessageContent(message("ordinary", "user", "Ordinary question")),
  ).toBe("Ordinary question");
  const { contextInput: _input, ...legacy } = user;
  expect(displayMessageContent(legacy)).toBe(user.content);
});
test("conversation workbenches validate read-only content presence", async () => {
  const registry = new UiRegistry(() => true);
  const context = {
    sessionId: "one",
    projectId: "p",
    runId: "ui",
    signal: new AbortController().signal,
  };
  let invalid = false;
  const contribution = {
    id: "example.canvas.workbench",
    slot: "pal.ui.workbench" as const,
    frontend: "workbench",
    workbench: { title: "Canvas", icon: "box" as const },
    requiredPermissions: ["pal.history.read" as const],
    conversationView: { title: "Canvas", placement: "workbench" as const },
    render: async () => ({
      title: "Canvas",
      conversationView: {
        hasContent: invalid ? ("false" as unknown as boolean) : false,
      },
      children: [],
    }),
  };
  registry.register("example.canvas", contribution, context.signal);
  const request = {
    id: contribution.id,
    sessionId: context.sessionId,
    locale: "en",
  };
  expect(await registry.request(request, context)).toMatchObject({
    conversationView: { hasContent: false },
  });
  invalid = true;
  await expect(registry.request(request, context)).rejects.toThrow();
});
test("native view projection exposes real message identities without tool arguments or system policy", () => {
  const input = [
    message("system", "system", "hidden"),
    {
      ...message("user", "user", "Question"),
      toolCalls: [
        { id: "tool", name: "read", input: { secret: "not visible" } },
      ],
    },
    message("answer", "assistant", "Answer"),
  ];
  const state = conversationViewState("session", input, {
    text: "Live",
    thinking: "Thinking",
    runId: "run",
  });
  expect(state.messages.map((item) => item.id)).toEqual(["user", "answer"]);
  expect(JSON.stringify(state)).not.toContain("not visible");
  expect(state.live?.runId).toBe("run");
  expect(() => conversationViewStateSchema.parse(state)).not.toThrow();
  expect(input[1]?.content).toBe("Question");
});
test("native view limits are explicit and do not mutate authoritative messages", () => {
  const messages = Array.from({ length: 1001 }, (_, index) =>
    message(String(index), "user", "x".repeat(3000)),
  );
  const state = conversationViewState("session", messages);
  expect(state.omittedMessages).toBe(1);
  expect(state.messages.some((item) => item.truncated)).toBe(true);
  expect(state.messages.reduce((sum, item) => sum + item.text.length, 0)).toBe(
    2000000,
  );
  expect(messages[1000]?.content).toHaveLength(3000);
  expect(() => conversationViewStateSchema.parse(state)).not.toThrow();
});

test("native display retains terminal outcomes and only exposes the scoped run identity and status", () => {
  const state = conversationViewState(
    "session",
    [{ ...message("answer", "assistant", "Partial"), outcome: "cancelled" }],
    undefined,
    { startMessageId: "question", status: "cancelled" },
  );
  expect(state.messages[0]?.outcome).toBe("cancelled");
  expect(state.run).toEqual({
    startMessageId: "question",
    status: "cancelled",
  });
  expect(() => conversationViewStateSchema.parse(state)).not.toThrow();
  expect(() =>
    conversationViewStateSchema.parse({
      ...state,
      run: { startMessageId: "question", status: "invented" },
    }),
  ).toThrow();
});

test("native identity projection exposes model and actor labels but not execution policy", () => {
  const execution = {
    roleName: "Reviewer",
    prompt: "PRIVATE_PROMPT",
    toolIds: ["private-tool"],
    selection: {
      profileId: "secret-profile",
      model: "role-model",
      reasoningEffort: "none" as const,
    },
    limits: { maxSteps: 4, maxTokens: 1000, maxDurationMs: 1000 },
  };
  const actor = conversationActor({ delegateExecution: execution });
  const metrics = {
    model: "actual-model",
    durationMs: 1,
    thinkingDurationMs: 0,
    thinkingTokens: 0,
    thinkingTokensEstimated: false,
    usage: { inputTokens: 1, outputTokens: 1 },
    usageSource: "provider" as const,
  };
  const state = conversationViewState(
    "session",
    [{ ...message("answer", "assistant", "Answer"), metrics }],
    undefined,
    { startMessageId: "question", status: "running", model: "startup-model" },
    actor,
  );
  expect(state.actor).toEqual({ name: "Reviewer", kind: "role" });
  expect(state.messages[0]?.model).toBe("actual-model");
  expect(state.run?.model).toBe("startup-model");
  expect(JSON.stringify(state)).not.toMatch(
    /PRIVATE_PROMPT|private-tool|secret-profile|role-model/,
  );
  expect(() => conversationViewStateSchema.parse(state)).not.toThrow();
  expect(() =>
    conversationViewStateSchema.parse({
      ...state,
      actor: { ...actor, prompt: "not allowed" },
    }),
  ).toThrow();
  expect(displayModel(" ")).toBeUndefined();
  expect(displayModel("x".repeat(401))).toBeUndefined();
  expect(
    conversationActor({ delegateExecution: { ...execution, roleName: " " } }),
  ).toBeUndefined();
});
