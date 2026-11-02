import { expect, test } from "vitest";
import { conversationViewState } from "../src/frontend/features/chat/conversation-view-state";
import type { ChatMessage } from "@anypal/contracts";
import {
  conversationActor,
  displayMessageContent,
  displayModel,
} from "@anypal/plugin-sdk/conversation-content";
import { messageMarkdown } from "../src/frontend/features/chat/message-export";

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

  expect(input[1]?.content).toBe("Question");
});
test("native view preserves the complete history and live text without mutating messages", () => {
  const messages = Array.from({ length: 1001 }, (_, index) =>
    message(String(index), "user", "x".repeat(3000)),
  );
  const live = {
    text: "x".repeat(100001),
    thinking: "y".repeat(100001),
    runId: "run",
  };
  const state = conversationViewState("session", messages, live);
  expect(state.omittedMessages).toBe(0);
  expect(state.messages).toHaveLength(1001);
  expect(state.messages.some((item) => item.truncated)).toBe(false);
  expect(state.messages.reduce((sum, item) => sum + item.text.length, 0)).toBe(
    3003000,
  );
  expect(state.live).toEqual(live);
  expect(messages[1000]?.content).toHaveLength(3000);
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

  expect(displayModel(" ")).toBeUndefined();
  expect(displayModel("x".repeat(401))).toBeUndefined();
  expect(
    conversationActor({ delegateExecution: { ...execution, roleName: " " } }),
  ).toBeUndefined();
});
