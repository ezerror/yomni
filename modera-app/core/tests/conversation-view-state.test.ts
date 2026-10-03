import { expect, test } from "vitest";
import { conversationViewState } from "../apps/desktop/src/renderer/src/features/chat/conversation-view-state";
import { conversationViewStateSchema } from "../apps/desktop/src/main/plugin-surfaces/policy";
import type { ChatMessage } from "@modera/contracts";

const message = (id: string, role: ChatMessage["role"], content: string): ChatMessage => ({ id, role, content, createdAt: "2026-10-03" });
test("native view projection exposes real message identities without tool arguments or system policy", () => {
  const input = [message("system", "system", "hidden"), { ...message("user", "user", "Question"), toolCalls: [{ id: "tool", name: "read", input: { secret: "not visible" } }] }, message("answer", "assistant", "Answer")];
  const state = conversationViewState("session", input, { text: "Live", thinking: "Thinking", runId: "run" });
  expect(state.messages.map(item => item.id)).toEqual(["user", "answer"]);
  expect(JSON.stringify(state)).not.toContain("not visible");
  expect(state.live?.runId).toBe("run");
  expect(() => conversationViewStateSchema.parse(state)).not.toThrow();
  expect(input[1]?.content).toBe("Question");
});
test("native view limits are explicit and do not mutate authoritative messages", () => {
  const messages = Array.from({ length: 1001 }, (_, index) => message(String(index), "user", "x".repeat(3000)));
  const state = conversationViewState("session", messages);
  expect(state.omittedMessages).toBe(1);
  expect(state.messages.some(item => item.truncated)).toBe(true);
  expect(state.messages.reduce((sum, item) => sum + item.text.length, 0)).toBe(2000000);
  expect(messages[1000]?.content).toHaveLength(3000);
  expect(() => conversationViewStateSchema.parse(state)).not.toThrow();
});
