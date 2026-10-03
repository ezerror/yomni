import { expect, test } from "vitest";
import { nativeTurns } from "../src/native-turns";

test("native user messages automatically become nodes and assistant/tool activity stays in its turn", () => {
  const transcript = { sessionId: "real", omittedMessages: 0, messages: [
    { id: "q1", role: "user" as const, text: "First" }, { id: "a1", role: "assistant" as const, text: "Progress" },
    { id: "t1", role: "tool" as const, text: "Tool result" }, { id: "a2", role: "assistant" as const, text: "Answer" },
    { id: "q2", role: "user" as const, text: "Follow up" },
  ], live: { runId: "run", text: "Streaming", thinking: "thinking" } };
  const turns = nativeTurns(transcript);
  expect(turns.map(turn => turn.id)).toEqual(["q1", "q2"]);
  expect(turns[0]?.messageIds).toEqual(["q1", "a1", "t1", "a2"]);
  expect(turns[0]?.answer).toBe("Progress\n\nAnswer");
  expect(turns[1]).toMatchObject({ sessionId: "real", running: true, answer: "Streaming" });
  expect(transcript.messages).toHaveLength(5);
});
test("deleted source messages remove their projection; no synthetic question is created for tool output", () => {
  expect(nativeTurns({ sessionId: "real", omittedMessages: 0, messages: [{ id: "tool", role: "tool", text: "result" }] })).toEqual([]);
});
